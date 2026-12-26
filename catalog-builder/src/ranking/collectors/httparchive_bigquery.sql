-- ============================================================================
-- HTTP Archive Web Font Usage Extractor (BigQuery Standard SQL)
-- ============================================================================
-- Purpose:
--   Extract top web font families by distinct origin count and percentage of
--   crawled origins from HTTP Archive, producing JSON directly compatible with:
--     vault_snapshots/ranking_signals/httparchive_fonts.json
--
-- Usage (manual run when you have a GCP project with BigQuery free tier):
--   1. Adjust `target_date` to the latest monthly HTTP Archive crawl date.
--   2. Run via `bq query`:
--        bq query --use_legacy_sql=false --format=prettyjson --max_rows=5000 \
--          < catalog-builder/src/ranking/collectors/httparchive_bigquery.sql \
--          > vault_snapshots/ranking_signals/httparchive_fonts.json
--   3. Re-run:
--        node catalog-builder/src/ranking/collectors/collect_web_usage.js --force
--
-- Cost Note:
--   Scanning `httparchive.crawl.parsed_css` or `httparchive.crawl.pages` across
--   a single desktop crawl partition can read hundreds of GB. Check dry-run
--   bytes first (`bq query --dry_run`) and optionally filter with a sample or
--   `rank <= 100000` (CrUX top 100k origins) to stay well within the 1 TB/mo
--   BigQuery free tier.
-- ============================================================================

DECLARE target_date DATE DEFAULT DATE '2025-12-01';
DECLARE target_client STRING DEFAULT 'desktop';
DECLARE max_crux_rank INT64 DEFAULT 100000; -- set NULL for all crawled origins

WITH scoped_pages AS (
  SELECT
    NET.REG_DOMAIN(page) AS origin,
    page,
    -- Extract font family names from Google Fonts <link> / CSS URLs in requests
    REGEXP_EXTRACT_ALL(
      COALESCE(JSON_QUERY(payload, '$._requests'), ''),
      r'fonts\.googleapis\.com/css2?\?[^"\'\s>]*family=([^&"\'\s>#]+)'
    ) AS gf_raw_params
  FROM `httparchive.crawl.pages`
  WHERE date = target_date
    AND client = target_client
    AND (max_crux_rank IS NULL OR rank <= max_crux_rank)
),

total_origins AS (
  SELECT COUNT(DISTINCT origin) AS origin_total
  FROM scoped_pages
  WHERE origin IS NOT NULL
),

-- Source 1: Google Fonts URL families (handles multi-family `family=Inter&family=Roboto:wght@400;700`)
gf_families AS (
  SELECT
    sp.origin,
    LOWER(TRIM(REGEXP_REPLACE(
      REPLACE(REPLACE(family_part, '+', ' '), '%20', ' '),
      r':.*$', ''
    ))) AS raw_name,
    'google_fonts_url' AS signal_src
  FROM scoped_pages sp,
    UNNEST(sp.gf_raw_params) AS gf_param,
    UNNEST(SPLIT(gf_param, '|')) AS family_part
  WHERE sp.origin IS NOT NULL
    AND family_part != ''
),

-- Source 2: Parsed CSS @font-face `font-family` declarations from stylesheets
css_font_faces AS (
  SELECT
    NET.REG_DOMAIN(pc.page) AS origin,
    LOWER(TRIM(REGEXP_REPLACE(
      JSON_VALUE(decl, '$.value'),
      r'^["\'\s]+|["\'\s]+$', ''
    ))) AS raw_name,
    'css_font_face' AS signal_src
  FROM `httparchive.crawl.parsed_css` pc
  JOIN scoped_pages sp ON sp.page = pc.page,
    UNNEST(JSON_QUERY_ARRAY(pc.css, '$.stylesheet.rules')) AS rule,
    UNNEST(JSON_QUERY_ARRAY(rule, '$.declarations')) AS decl
  WHERE pc.date = target_date
    AND pc.client = target_client
    AND JSON_VALUE(rule, '$.type') = 'font-face'
    AND LOWER(JSON_VALUE(decl, '$.property')) = 'font-family'
),

all_font_hits AS (
  SELECT origin, raw_name, signal_src FROM gf_families
  UNION ALL
  SELECT origin, raw_name, signal_src FROM css_font_faces
),

cleaned_hits AS (
  SELECT
    origin,
    raw_name AS name,
    REGEXP_REPLACE(
      REGEXP_REPLACE(raw_name, r'[^a-z0-9]+', '-'),
      r'^-+|-+$', ''
    ) AS slug,
    signal_src
  FROM all_font_hits
  WHERE raw_name IS NOT NULL
    AND LENGTH(raw_name) BETWEEN 2 AND 80
    -- Filter generic CSS keywords and common icon/system pseudo-families
    AND raw_name NOT IN (
      'inherit', 'initial', 'unset', 'sans-serif', 'serif', 'monospace',
      'cursive', 'fantasy', 'system-ui', 'ui-sans-serif', 'ui-serif',
      'ui-monospace', 'emoji', 'math', 'fangsong',
      'fontawesome', 'font awesome 5 free', 'font awesome 5 brands',
      'font awesome 6 free', 'font awesome 6 brands', 'material icons',
      'dashicons', 'glyphicons halflings', 'eicons', 'slick', 'icomoon'
    )
)

SELECT
  -- Preserve display casing via ANY_VALUE / INITCAP fallback
  INITCAP(ch.name) AS name,
  ch.slug AS slug,
  COUNT(DISTINCT ch.origin) AS httpArchiveOrigins,
  ROUND(100.0 * COUNT(DISTINCT ch.origin) / NULLIF(MAX(t.origin_total), 0), 4) AS httpArchivePct,
  COUNT(DISTINCT IF(ch.signal_src = 'google_fonts_url', ch.origin, NULL)) AS gfUrlOrigins,
  COUNT(DISTINCT IF(ch.signal_src = 'css_font_face', ch.origin, NULL)) AS cssFontFaceOrigins
FROM cleaned_hits ch
CROSS JOIN total_origins t
WHERE ch.slug != ''
GROUP BY ch.slug, ch.name
HAVING httpArchiveOrigins >= 20
ORDER BY httpArchiveOrigins DESC
LIMIT 5000;
