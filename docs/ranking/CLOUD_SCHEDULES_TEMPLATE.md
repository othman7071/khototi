# Cloud Schedules Template — Ranking & Ingestion Automation

> **STATUS: MONTHLY ACTIVE · WEEKLY DISABLED (MANUAL-ONLY)**
> `Monthly Popularity Refresh` is active in `.github/workflows/monthly-popularity-refresh.yml` (`othman7071/khototi`). `Weekly Ingest and Rank (4 Sources)` in `.github/workflows/weekly-ingest.yml` has its cron schedule removed and is disabled (`workflow_dispatch` manual-only). It fetches **only** `vk_topic`, `dafontfile`, `fondfont`, and `fontshub` with no font limit (`--limit=0`), pulls state from R2 (`--pull-r2`), rebuilds `foundry_db.json.gz`, and uploads snapshot + `_state/` back to R2.

## Jobs Overview

| Job | Recommended Schedule (UTC) | Command | Purpose |
| --- | --- | --- | --- |
| **Monthly Popularity Refresh** | `0 3 1 * *` (1st of each month, 03:00 UTC) | `node catalog-builder/src/monthly_popularity_refresh.js --upload-r2` | Refreshes all R1 external signals, recomputes v9 scores in memory while preserving 100% of v3 fields and manifest metadata, writes audit report, writes snapshots atomically, and uploads to R2. |
| **Weekly Ingest & Rank** | `0 4 * * 1` (Mondays, 04:00 UTC) | `node catalog-builder/src/weekly_ingest_and_rank.js --upload-r2` | Ingests newly released fonts, scores new entries incrementally against cached R1 signals, updates snapshots atomically, and uploads to R2. *(Script planned for future phase.)* |

## Required Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `R2_ACCOUNT_ID` | Yes (with `--upload-r2`) | Cloudflare account ID used to build `<accountId>.r2.cloudflarestorage.com`. |
| `R2_ACCESS_KEY_ID` | Yes (with `--upload-r2`) | R2 S3-compatible access key with PUT/HEAD access to the target bucket. |
| `R2_SECRET_ACCESS_KEY` | Yes (with `--upload-r2`) | R2 S3-compatible secret key. |
| `R2_BUCKET` | Yes (with `--upload-r2`) | Target Cloudflare R2 bucket name. |
| `R2_PREFIX` | Optional | Key prefix inside the bucket (defaults to `snapshots/v8` in `upload_to_r2.js`). |

Optional tuning:
- `R2_CONCURRENCY` (defaults to `16`, range `1..32`).

## CLI Flags (`monthly_popularity_refresh.js`)

- `--skip-collect` — Skip live R1 signal collection and reuse cached JSON under `vault_snapshots/ranking_signals/`.
- `--dry-run` — Compute scores, verify v3 field preservation, and write `docs/ranking/RANKING_AUDIT_REPORT.md` without modifying `catalog_master.json.gz`, `popularity_and_packs.json.gz`, or `manifest.json`.
- `--upload-r2` — After atomic local writes succeed (ignored in `--dry-run`), invoke `node catalog-builder/src/upload_to_r2.js`, which uploads data files first and `manifest.json` strictly last.

## Exit Codes

| Code | Meaning |
| ---: | --- |
| `0` | Completed successfully (all v3 preservation checks passed, snapshots written/uploaded if live). |
| `1` | Fatal error, collector failure, v3 field preservation assertion failure, or R2 upload error. |

## GitHub Actions Template (NOT DEPLOYED)

```yaml
name: Monthly Popularity Refresh

on:
  schedule:
    - cron: "0 3 1 * *"
  workflow_dispatch:
    inputs:
      dry_run:
        description: "Run in dry-run mode (no snapshot writes or R2 upload)"
        type: boolean
        default: true

jobs:
  refresh-popularity:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    env:
      R2_ACCOUNT_ID: ${{ secrets.R2_ACCOUNT_ID }}
      R2_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}
      R2_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}
      R2_BUCKET: ${{ secrets.R2_BUCKET }}
      R2_PREFIX: ${{ secrets.R2_PREFIX }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - name: Run monthly popularity refresh
        run: |
          if [ "${{ inputs.dry_run }}" = "true" ]; then
            node catalog-builder/src/monthly_popularity_refresh.js --dry-run
          else
            node catalog-builder/src/monthly_popularity_refresh.js --upload-r2
          fi
      - name: Upload audit report artifact
        uses: actions/upload-artifact@v4
        with:
          name: ranking-audit-report
          path: docs/ranking/RANKING_AUDIT_REPORT.md
```

### Weekly Ingest & Rank (GitHub Actions Template — NOT DEPLOYED)

```yaml
name: Weekly Ingest and Rank

on:
  schedule:
    - cron: "0 4 * * 1"
  workflow_dispatch:

jobs:
  weekly-ingest:
    runs-on: ubuntu-latest
    timeout-minutes: 45
    env:
      R2_ACCOUNT_ID: ${{ secrets.R2_ACCOUNT_ID }}
      R2_ACCESS_KEY_ID: ${{ secrets.R2_ACCESS_KEY_ID }}
      R2_SECRET_ACCESS_KEY: ${{ secrets.R2_SECRET_ACCESS_KEY }}
      R2_BUCKET: ${{ secrets.R2_BUCKET }}
      R2_PREFIX: ${{ secrets.R2_PREFIX }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - name: Run weekly ingest and incremental ranking
        run: node catalog-builder/src/weekly_ingest_and_rank.js --upload-r2
```

## Railway Cron Template (NOT DEPLOYED)

1. **Service: `fontssync-monthly-rank`**
   - **Cron schedule:** `0 3 1 * *`
   - **Start command:** `node catalog-builder/src/monthly_popularity_refresh.js --upload-r2`
   - **Env vars:** `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_PREFIX`
   - **Restart policy:** `Never` (alert on non-zero exit code)

2. **Service: `fontssync-weekly-ingest`**
   - **Cron schedule:** `0 4 * * 1`
   - **Start command:** `node catalog-builder/src/weekly_ingest_and_rank.js --upload-r2`
   - **Env vars:** `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_PREFIX`
   - **Restart policy:** `Never`

## Rollback Procedure

Because `upload_to_r2.js` publishes `manifest.json` strictly **last** and local writers use atomic `.tmp` + rename:

1. **Before switching live**, retain a backup copy of the previous `vault_snapshots/catalog_master.json.gz`, `vault_snapshots/popularity_and_packs.json.gz`, and `vault_snapshots/manifest.json` (or enable Cloudflare R2 object versioning / versioned prefixes such as `snapshots/v8-YYYYMMDD`).
2. **If a bad snapshot is published locally:** restore the backed-up `catalog_master.json.gz`, `popularity_and_packs.json.gz`, and `manifest.json`, verify checksums match `manifest.json`, and re-run `node catalog-builder/src/monthly_popularity_refresh.js --skip-collect --dry-run` to inspect the audit report.
3. **If a bad snapshot is published to R2:** restore the previous object versions in R2 (or upload the backed-up files via `node catalog-builder/src/upload_to_r2.js --force`), keeping `manifest.json` published strictly last so clients atomically revert on their next manifest check.
4. **If v3 field preservation fails (exit code `1`):** no snapshot files are written; inspect the error message listing the mismatched field counts and fix the patch logic before retrying.
