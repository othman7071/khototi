/**
 * Multi-source Font Promo Poster Providers & Parsers for Khototi v8.x (Phase T2).
 *
 * Strict policy:
 *   - Fetches ONLY promo posters *of* the font itself (never "in-use" photos).
 *   - fontsinuse.com and typewolf.com are strictly excluded across all providers and fallbacks.
 *   - Pinterest is excluded by default to prevent unrelated pin noise.
 *   - Respects HTTP 429/403/CAPTCHA/soft-blocks with per-provider cooldowns.
 *   - Never performs blocking HEAD storms; returns ranked candidates + fallback mirrors.
 */
const crypto = require("crypto");
const path = require("path");

const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const PROVIDER_NAMES = ["adobe", "foundry", "ddg", "yandex", "bing"];

const PROVIDER_MIN_GAP_MS = {
    adobe: 150,
    foundry: 250,
    bing: 250,
    ddg: 2000,
    yandex: 500,
};

const COOLDOWN_RATE_LIMIT_MS = 15 * 60 * 1000; // 15 min on HTTP 429/403 (non-DDG)
const COOLDOWN_SOFT_BLOCK_MS = 5 * 60 * 1000; // 5 min on 2x empty HTTP 200 or challenge
const COOLDOWN_DDG_INITIAL_MS = 2 * 60 * 1000; // 2 min initial cooldown for DDG 202/403/429
const COOLDOWN_DDG_MAX_MS = 5 * 60 * 1000; // 5 min max escalating cooldown for DDG

const BEHANCE_PLACEHOLDER_FINGERPRINTS = [
    { bytes: 6243, sha256: "b93335f60b26a80be66daf25144033e4b09b1abeee9812c56dbdcb2cb334952c" },
    { bytes: 3727, sha256: "cca810ed1fdc92fafb262e6fd9296a6e2675343c9d69e556e139d72bbd009358" },
];

const COLOR_VERIFIED_SOURCES = new Set(["adobe_direct", "foundry_direct", "bing_color", "ddg_search"]);

// Tier-1 Official Font Stores, Foundries & Type Presentation Galleries
// (FontsInUse and Typewolf are STRICTLY EXCLUDED)
const TIER1_PROMO_HOSTS = [
    "myfonts.com",
    "youworkforthem.com",
    "fontspring.com",
    "creativemarket.com",
    "behance.net",
    "29lt.com",
    "type-together.com",
    "boutrosfonts.com",
    "fontshare.com",
    "futurefonts.xyz",
    "pangrampangram.com",
    "linotype.com",
    "monotype.com",
    "commercialtype.com",
    "colophon-foundry.org",
    "klim.co.nz",
    "dinamo.ch",
    "atipofoundry.com",
    "paratype.com",
    "latinotype.com",
    "daltonmaag.com",
    "typography.com",
    "grillitype.com",
    "productiontype.com",
    "emigre.com",
    "houseind.com",
    "sudtipos.com",
    "hvdfonts.com",
    "velvetyne.fr",
    "arabictype.com",
    "tptq-arabic.com",
    "khatt.net",
    "sakkal.com",
    "fontfabric.com",
    "indiantypefoundry.com",
    "typenetwork.com",
    "elements.envato.com",
    "graphicriver.net",
    "designcuts.com",
    "7ntypes.com",
    "letterena.com",
    "denustudios.com",
    "maulanacreative.net",
    "letterhend.com",
    "khurasanstudio.com",
    "din-studio.com",
    "sensatype.com",
    "alitdesign.net",
    "craftsupply.co",
    "rantaustudio.com",
];

const ARABIC_FOUNDRY_HOSTS = [
    "29lt.com",
    "boutrosfonts.com",
    "arabictype.com",
    "tptq-arabic.com",
    "khatt.net",
    "sakkal.com",
];

// Tier-2 Craft Font Marketplaces — require foundry match (or Arabic signal for Arabic fonts)
const TIER2_CRAFT_HOSTS = ["creativefabrica.com", "fontbundles.net", "fontspace.com"];

const DEDICATED_FONT_STORES = new Set(TIER1_PROMO_HOSTS.filter((h) => h !== "behance.net"));

const EXCLUDED_BLOG_HOSTS = new Set(["typographica.org", "ilovetypography.com"]);

const EXCLUDED_FOUNDRY_HOSTS = new Set([
    "fontsinuse.com",
    "typewolf.com",
    "typographica.org",
    "ilovetypography.com",
    "instagram.com",
    "facebook.com",
    "twitter.com",
    "x.com",
    "vk.com",
    "vk.ru",
    "pinterest.com",
    "pinimg.com",
    "youtube.com",
    "wikipedia.org",
]);

const GENERIC_FOUNDRY_NAMES = new Set([
    "",
    "unknown",
    "independent",
    "google fonts",
    "google",
    "various",
    "misc",
    "free",
]);

// Extra style words that indicate a *different* sibling font when not present in payload.family
const SIBLING_MODIFIERS = [
    "signature",
    "script",
    "calligraphy",
    "brush",
    "handwritten",
    "handwriting",
    "duo",
    "tattoo",
    "gothic",
    "blackletter",
    "pixel",
    "graffiti",
    "stencil",
    "retro",
    "vintage",
    "slab",
    "mono",
    "monospace",
    "condensed",
    "rounded",
    "outline",
    "shadow",
    "3d",
    "horror",
    "comic",
    "cartoon",
    "wedding",
];

// Reject Behance projects that are client/branding/packaging projects *using* a font rather than presenting the font
const NON_FONT_PROJECT_RE =
    /\b(branding|brand\s+identity|visual\s+identity|packaging|website|web\s+design|ui\/ux|ux\/ui|app\s+design|mobile\s+app|album\s+cover|book\s+cover|magazine|editorial\s+design|rebrand|campaign|architecture|interior|fashion|photography|illustration\s+series|concert|festival|exhibition|menu\s+design|restaurant|cafe|coffee|skincare|cosmetics)\b/i;

const EXCLUDED_SITE_RE = /(?:^|[\s/:.@])(?:[a-z0-9-]+\.)*(?:fontsinuse\.com|typewolf\.com)(?:[/:?#]|$)/i;
const EXCLUDED_BLOG_RE = /(?:^|[\s/:.@])(?:[a-z0-9-]+\.)*(?:typographica\.org|ilovetypography\.com)(?:[/:?#]|$)/i;
const PINTEREST_HOST_RE = /(?:^|\.)(?:pinterest\.[a-z.]+|pinimg\.com)$/i;

const BEHANCE_WEBP_MODULE_RE =
    /^(https:\/\/mir-s3-cdn-cf\.behance\.net\/project_modules\/)(?:max_3840_webp|1400_webp)\/([^/?#]+)\.(jpe?g|png)(?:\?.*)?$/i;

// ==================== PER-PROVIDER COOLDOWN STATE ====================

function createEmptyProviderState() {
    return {
        disabledUntil: 0,
        consecutiveEmpty: 0,
        consecutiveErrors: 0,
        lastFetchAt: 0,
    };
}

const providerStates = {};
for (const name of PROVIDER_NAMES) {
    providerStates[name] = createEmptyProviderState();
}

function getProviderState(provider) {
    if (!providerStates[provider]) {
        providerStates[provider] = createEmptyProviderState();
    }
    return providerStates[provider];
}

function getProviderStates() {
    const snap = {};
    for (const name of Object.keys(providerStates)) {
        snap[name] = { ...providerStates[name] };
    }
    return snap;
}

function resetProviderStates() {
    for (const name of Object.keys(providerStates)) {
        providerStates[name] = createEmptyProviderState();
    }
}

function isProviderCoolingDown(provider, now = Date.now()) {
    const st = getProviderState(provider);
    return st.disabledUntil > now;
}

function recordProviderResult(provider, outcome = {}, now = Date.now()) {
    const st = getProviderState(provider);
    if (outcome.rateLimited) {
        st.consecutiveErrors += 1;
        const duration =
            provider === "ddg"
                ? st.consecutiveErrors <= 1
                    ? COOLDOWN_DDG_INITIAL_MS
                    : COOLDOWN_DDG_MAX_MS
                : COOLDOWN_RATE_LIMIT_MS;
        st.disabledUntil = Math.max(st.disabledUntil, now + duration);
        return st;
    }
    if (outcome.challenge) {
        st.consecutiveErrors += 1;
        const duration =
            provider === "ddg"
                ? st.consecutiveErrors <= 1
                    ? COOLDOWN_DDG_INITIAL_MS
                    : COOLDOWN_DDG_MAX_MS
                : COOLDOWN_SOFT_BLOCK_MS;
        st.disabledUntil = Math.max(st.disabledUntil, now + duration);
        return st;
    }
    if (outcome.rawEmpty) {
        st.consecutiveEmpty += 1;
        if (st.consecutiveEmpty >= 2) {
            st.disabledUntil = Math.max(st.disabledUntil, now + COOLDOWN_SOFT_BLOCK_MS);
        }
        return st;
    }
    if (outcome.error) {
        st.consecutiveErrors += 1;
        if (st.consecutiveErrors >= 3) {
            st.disabledUntil = Math.max(st.disabledUntil, now + COOLDOWN_SOFT_BLOCK_MS);
        }
        return st;
    }
    if (outcome.ok) {
        st.consecutiveEmpty = 0;
        st.consecutiveErrors = 0;
    }
    return st;
}

// ==================== PURE HELPERS ====================

function normalizeKey(str) {
    return String(str || "")
        .toLowerCase()
        .replace(/[^a-z0-9\u0600-\u06ff]+/g, "");
}

function slugifyFamily(str) {
    return String(str || "")
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
}

function tokenizeWords(str) {
    return String(str || "")
        .toLowerCase()
        .replace(/[_/\\|·–—-]+/g, " ")
        .replace(/[^a-z0-9\u0600-\u06ff\s]+/g, " ")
        .trim()
        .split(/\s+/)
        .filter(Boolean);
}

function decodeHtmlEntities(s) {
    return String(s || "")
        .replace(/&quot;/g, '"')
        .replace(/&#34;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&amp;/g, "&");
}

function decodeHtmlUrl(u) {
    return decodeHtmlEntities(
        String(u || "")
            .replace(/\\u002F/gi, "/")
            .replace(/\\\//g, "/")
    ).trim();
}

function normalizeHttpUrl(u, baseUrl) {
    let raw = decodeHtmlUrl(u);
    if (!raw) return "";
    if (raw.startsWith("//")) raw = `https:${raw}`;
    if (baseUrl && !/^https?:\/\//i.test(raw)) {
        try {
            raw = new URL(raw, baseUrl).href;
        } catch {
            return "";
        }
    }
    if (!/^https?:\/\//i.test(raw)) return "";
    return raw;
}

function extractHost(urlStr) {
    if (!urlStr) return "";
    try {
        return new URL(urlStr).hostname.replace(/^www\./, "").toLowerCase();
    } catch {
        return "";
    }
}

function hostMatches(host, domain) {
    return Boolean(host) && (host === domain || host.endsWith("." + domain));
}

function isExcludedSiteUrl(url) {
    if (!url) return false;
    const s = String(url).trim();
    const host = extractHost(s);
    if (host && (hostMatches(host, "fontsinuse.com") || hostMatches(host, "typewolf.com"))) {
        return true;
    }
    return EXCLUDED_SITE_RE.test(s);
}

function isExcludedBlogUrl(url) {
    if (!url) return false;
    const s = String(url).trim();
    const host = extractHost(s);
    if (host && Array.from(EXCLUDED_BLOG_HOSTS).some((d) => hostMatches(host, d))) {
        return true;
    }
    return EXCLUDED_BLOG_RE.test(s);
}

function isBehanceCdnUrl(url) {
    return /^https?:\/\/mir-s3-cdn-cf\.behance\.net\//i.test(String(url || "").trim());
}

function isColorVerifiedSource(source) {
    return COLOR_VERIFIED_SOURCES.has(String(source || ""));
}

function clamp(n, min, max) {
    return Math.max(min, Math.min(max, n));
}

function isBadImageUrl(u) {
    if (!u) return true;
    const s = String(u);
    if (isExcludedSiteUrl(s) || isExcludedBlogUrl(s)) return true;
    // Allow Yandex image-search CDN mirror thumbnails (hostname starts with "avatars.mds.yandex.net")
    if (/^https:\/\/avatars\.mds\.yandex\.net\/i\?/i.test(s)) return false;
    return /360x344|top_hat|duck|logo|avatar|icon|badge|placeholder|opengraph|google-fonts|fontshub|fondfont|favicon|sprite|nameplate|profile_pic|user_avatar|banner_ad|\/avatars\/|\/static\/samples\/|\/use-media-items\/|fontsinuse\.com|typewolf\.com|typographica\.org|ilovetypography\.com|cardshot|pps\.services\.adobe\.com|afwebcdn\.fonts\.adobe\.com|susi_light_modal_bg|\/api\/profile\/|see\.fontimg\.com|fontbrain\.com|tint\.fontspring\.com|fontsquirrel\.com|dafontfile\.org|elements-preview-images-0\.imgix\.net|blogger\.googleusercontent\.com|sun9-\d+\.userapi\.com|creativefabrica\.com\/wp-content\/uploads\/|profile_image|headshot|portrait|author[-_]|designer[-_]|team[-_]|bio[-_]|-overlay-|-vs-|comparison|charmap|glyph[-_]?table|character[-_]?map/i.test(
        s
    );
}

function imageStemKey(u) {
    const clean = String(u || "")
        .split("?")[0]
        .replace(/\/cdn-cgi\/image\/[^/]+\//i, "/")
        .toLowerCase();
    const base = path.basename(clean).replace(/\.(jpg|jpeg|png|webp|gif)$/i, "");
    return base
        .replace(/@\dx$/i, "")
        .replace(/_\d+x\d+$/i, "")
        .replace(/-\d+x\d+$/i, "")
        .replace(/_\d+w$/i, "");
}

/**
 * Ordered Behance fallback URL chain for live resilience.
 * Keeps `max_3840_webp/<hash>.jpg` first (it returns HTTP 200 image/webp on Behance's CDN),
 * followed by `1400/` and `fs/`.
 */
function getBehanceFallbackUrls(url) {
    const raw = String(url || "").trim();
    if (!raw) return [];
    const m = raw.match(BEHANCE_WEBP_MODULE_RE);
    if (!m) return [raw];
    const base = m[1];
    const hash = m[2];
    const ext = m[3].toLowerCase() === "png" ? "png" : "jpg";
    const chain = [raw, `${base}1400/${hash}.${ext}`, `${base}fs/${hash}.${ext}`];
    if (ext === "png") {
        chain.push(`${base}1400/${hash}.jpg`, `${base}fs/${hash}.jpg`);
    }
    return [...new Set(chain)];
}

/**
 * Verifies ONLY `mir-s3-cdn-cf.behance.net` URLs against HTTP 404/410 and the two exact
 * Behance empty-placeholder PNG fingerprints (6243 B and 3727 B), even when served as HTTP 200.
 * Non-Behance URLs pass straight through with zero network requests.
 * Transient errors/timeouts keep the URL so slow networks never cause false rejections.
 */
async function verifyBehanceCandidateUrl(url, { fetchFn = fetch, timeoutMs = 2500, hashFn } = {}) {
    const raw = String(url || "").trim();
    if (!isBehanceCdnUrl(raw)) {
        return { ok: true, url: raw, reason: "non_behance_passthrough" };
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        const res = await fetchFn(raw, {
            method: "HEAD",
            headers: { "User-Agent": USER_AGENT },
            redirect: "follow",
            signal: ctrl.signal,
        });
        if (res.status === 404 || res.status === 410) {
            return { ok: false, url: raw, reason: "http_404" };
        }
        const ct = String(res.headers?.get?.("content-type") || "").toLowerCase();
        const clRaw = res.headers?.get?.("content-length");
        const cl = clRaw !== null && clRaw !== undefined && clRaw !== "" ? Number(clRaw) : 0;

        if (ct.includes("image/png") && BEHANCE_PLACEHOLDER_FINGERPRINTS.some((fp) => fp.bytes === cl)) {
            const getRes = await fetchFn(raw, {
                method: "GET",
                headers: { "User-Agent": USER_AGENT },
                redirect: "follow",
                signal: ctrl.signal,
            });
            if (getRes.status === 404 || getRes.status === 410) {
                return { ok: false, url: raw, reason: "http_404" };
            }
            const buf = Buffer.from(await getRes.arrayBuffer());
            const sha256 = hashFn ? hashFn(buf) : crypto.createHash("sha256").update(buf).digest("hex");
            if (BEHANCE_PLACEHOLDER_FINGERPRINTS.some((fp) => fp.sha256 === sha256 && fp.bytes === buf.length)) {
                return { ok: false, url: raw, reason: "behance_placeholder", sha256, bytes: buf.length };
            }
            return { ok: true, url: raw, reason: "verified_png" };
        }

        if (res.ok || res.status === 405) {
            return { ok: true, url: raw, reason: "head_ok" };
        }
        return { ok: true, url: raw, reason: "transient_keep" };
    } catch {
        return { ok: true, url: raw, reason: "transient_keep" };
    } finally {
        clearTimeout(timer);
    }
}

async function resolveVerifiedBehanceCandidate(url, { fetchFn = fetch, timeoutMs = 2500, hashFn, markDead } = {}) {
    const raw = String(url || "").trim();
    if (!isBehanceCdnUrl(raw)) {
        return { ok: true, url: raw, reason: "non_behance_passthrough" };
    }
    const chain = getBehanceFallbackUrls(raw);
    let lastReason = "http_404";
    for (const variant of chain) {
        const check = await verifyBehanceCandidateUrl(variant, { fetchFn, timeoutMs, hashFn });
        if (check.ok) {
            return { ok: true, url: variant, reason: check.reason };
        }
        lastReason = check.reason;
        if (typeof markDead === "function") markDead(variant);
    }
    return { ok: false, url: raw, reason: lastReason };
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function detectChallengeHtml(html, rawCount = 0) {
    const s = String(html || "");
    if (!s) return false;
    if (
        /showcaptcha|smartcaptcha-container|g-recaptcha|h-captcha|cf-challenge-running|\/cdn-cgi\/challenge-platform|\/sorry\/index|anomaly\.js/i.test(
            s
        )
    ) {
        return true;
    }
    const titleM = s.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (titleM && /\b(captcha|robot|verify you are human|attention required|access denied)\b/i.test(titleM[1])) {
        return true;
    }
    if (rawCount === 0 && /captcha|are you a robot|verify you are human|unusual traffic/i.test(s)) {
        return true;
    }
    return false;
}

async function politeFetchProvider(provider, url, opts = {}) {
    const timeoutMs = opts.timeoutMs || 8000;
    const fetchFn = opts.fetchFn || fetch;
    const st = getProviderState(provider);
    if (!opts.ignoreCooldown && isProviderCoolingDown(provider)) {
        return { status: 0, text: null, ok: false, skipped: true, throttled: true };
    }

    const minGap = PROVIDER_MIN_GAP_MS[provider] || 400;
    const gap = minGap - (Date.now() - st.lastFetchAt);
    if (gap > 0) await sleep(gap);
    st.lastFetchAt = Date.now();

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
        const res = await fetchFn(url, {
            signal: ac.signal,
            headers: {
                "User-Agent": USER_AGENT,
                Accept: "application/json,text/html,*/*",
                "Accept-Language": "en-US,en;q=0.9",
                ...(opts.headers || {}),
            },
        });
        if (res.status === 429 || res.status === 403) {
            recordProviderResult(provider, { rateLimited: true });
            return { status: res.status, text: null, ok: false, rateLimited: true, throttled: true };
        }
        const text = res.ok ? await res.text() : null;
        return { status: res.status, text, ok: Boolean(res.ok), rateLimited: false, throttled: false };
    } catch {
        return { status: 0, text: null, ok: false, error: true, throttled: false };
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Checks if `title` or `pageUrl` contains the exact ordered phrase `famTokens`
 * AND does not attach a conflicting sibling-font modifier (e.g. "Signature", "Script")
 * that isn't part of the target font family name.
 */
function hasStrictFontTitleMatch(title, pageUrl, famTokens, famSet) {
    const titleTokens = tokenizeWords(title);
    const urlTokens = tokenizeWords(pageUrl);

    const findPhraseIdx = (tokens) => {
        if (famTokens.length === 0 || tokens.length < famTokens.length) return -1;
        for (let i = 0; i <= tokens.length - famTokens.length; i++) {
            let ok = true;
            for (let j = 0; j < famTokens.length; j++) {
                if (tokens[i + j] !== famTokens[j]) {
                    ok = false;
                    break;
                }
            }
            if (ok) return i;
        }
        return -1;
    };

    const tIdx = findPhraseIdx(titleTokens);
    const uIdx = findPhraseIdx(urlTokens);
    if (tIdx === -1 && uIdx === -1) return { matched: false, exactTitleLead: false };

    if (tIdx !== -1) {
        const nextWord = titleTokens[tIdx + famTokens.length] || "";
        const prevWord = tIdx > 0 ? titleTokens[tIdx - 1] : "";
        if (
            (nextWord && SIBLING_MODIFIERS.includes(nextWord) && !famSet.has(nextWord)) ||
            (prevWord && SIBLING_MODIFIERS.includes(prevWord) && !famSet.has(prevWord))
        ) {
            return { matched: false, exactTitleLead: false };
        }
    }
    if (uIdx !== -1 && tIdx === -1) {
        const nextU = urlTokens[uIdx + famTokens.length] || "";
        if (nextU && SIBLING_MODIFIERS.includes(nextU) && !famSet.has(nextU)) {
            return { matched: false, exactTitleLead: false };
        }
    }

    return { matched: true, exactTitleLead: tIdx === 0 };
}

function isFontPresentationPage(title, pageUrl, host, foundryHost) {
    const titleLow = String(title || "").toLowerCase();
    const combined = `${titleLow} ${String(pageUrl || "").toLowerCase()}`;

    if (hostMatches(host, "behance.net")) {
        // Behance MUST be a dedicated font / typeface / specimen project — never branding/packaging/web using the font
        if (NON_FONT_PROJECT_RE.test(titleLow)) return false;
        return /\b(font|fonts|fontfamily|typeface|type\s+specimen|specimen|type\s+family|type\s+system|type\s+design|foundry|typography\s+poster)\b|خط/i.test(
            titleLow
        );
    }

    if (DEDICATED_FONT_STORES.has(host)) return true;
    if (TIER1_PROMO_HOSTS.some((d) => d !== "behance.net" && hostMatches(host, d))) return true;
    if (foundryHost && hostMatches(host, foundryHost)) return true;

    return /\b(font|fonts|typeface|type\s+specimen|specimen|type\s+family|type\s+system|foundry)\b|خط/i.test(combined);
}

function buildFontContext(payload = {}) {
    const family = String(payload.family || "").trim();
    const famTokens = tokenizeWords(family);
    const famSet = new Set(famTokens);
    const rawFoundry = String(payload.foundry || "").trim();
    const hasRealFoundry = !GENERIC_FOUNDRY_NAMES.has(rawFoundry.toLowerCase());
    const foundryTokens = hasRealFoundry ? tokenizeWords(rawFoundry).filter((w) => w.length >= 3) : [];
    const rawFoundryUrl = String(payload.foundryUrl || "").trim();
    const rawFoundryHost = extractHost(rawFoundryUrl);
    const isExcludedFoundry =
        !rawFoundryHost ||
        isExcludedSiteUrl(rawFoundryUrl) ||
        isExcludedBlogUrl(rawFoundryUrl) ||
        EXCLUDED_FOUNDRY_HOSTS.has(rawFoundryHost) ||
        Array.from(EXCLUDED_FOUNDRY_HOSTS).some((d) => hostMatches(rawFoundryHost, d));
    const foundryHost = isExcludedFoundry ? "" : rawFoundryHost;

    const scriptsArr = Array.isArray(payload.scripts) ? payload.scripts.map(String) : [];
    const isArabic =
        /ar/i.test(String(payload.script || "")) ||
        Boolean(payload.supports_arabic) ||
        scriptsArr.some((s) => /arab/i.test(s)) ||
        /[\u0600-\u06ff]/.test(family);

    return {
        payload,
        family,
        slug: slugifyFamily(payload.slug || ""),
        familySlug: slugifyFamily(family),
        famTokens,
        famSet,
        rawFoundry,
        hasRealFoundry,
        foundryTokens,
        foundryUrl: isExcludedFoundry ? "" : rawFoundryUrl,
        foundryHost,
        isArabic,
    };
}

function cleanFallbackList(rawFallbacks, primaryUrl) {
    const out = [];
    const seen = new Set([String(primaryUrl || "").toLowerCase()]);
    for (const fb of rawFallbacks || []) {
        const norm = normalizeHttpUrl(fb);
        if (!norm || !/^https:\/\//i.test(norm)) continue;
        if (isExcludedSiteUrl(norm) || isBadImageUrl(norm)) continue;
        const k = norm.toLowerCase();
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(norm);
    }
    return out;
}

function scoreAndFilterCandidate({ imgUrl, pageUrl, title, w, h, fallbackUrls = [] }, ctx, sourceTag) {
    const cleanImg = normalizeHttpUrl(imgUrl);
    const cleanPage = normalizeHttpUrl(pageUrl);
    if (!cleanImg || !cleanPage || !/^https:\/\//i.test(cleanImg)) return null;
    if (isExcludedSiteUrl(cleanImg) || isExcludedSiteUrl(cleanPage)) return null;
    if (isExcludedBlogUrl(cleanImg) || isExcludedBlogUrl(cleanPage)) return null;
    if (isBadImageUrl(cleanImg)) return null;

    const width = Number(w || 0);
    const height = Number(h || 0);
    if ((width > 0 && width < 240) || (height > 0 && height < 150)) return null;
    if (width > 0 && height > 0 && (width / height > 3.5 || height / width > 2.5)) return null;

    const host = extractHost(cleanPage);
    if (!host) return null;
    if (hostMatches(host, "fontsinuse.com") || hostMatches(host, "typewolf.com")) return null;
    if (Array.from(EXCLUDED_BLOG_HOSTS).some((d) => hostMatches(host, d))) return null;
    if (PINTEREST_HOST_RE.test(host) || PINTEREST_HOST_RE.test(extractHost(cleanImg))) return null;

    const cleanTitle = decodeHtmlEntities(String(title || "")).trim();
    const combinedLow = `${cleanTitle} ${cleanPage}`.toLowerCase();
    const foundryMatched =
        ctx.foundryTokens.length > 0 && ctx.foundryTokens.some((ft) => ft.length >= 3 && combinedLow.includes(ft));
    const hasArabicSignal = /\barabic\b|عربي|عربى|خط/i.test(combinedLow);
    const isColorSource = isColorVerifiedSource(sourceTag);

    let tier = -1;
    if (ctx.foundryHost && hostMatches(host, ctx.foundryHost)) {
        tier = 0;
    } else if (hostMatches(host, "behance.net")) {
        tier = 2;
    } else if (TIER1_PROMO_HOSTS.some((d) => d !== "behance.net" && hostMatches(host, d))) {
        tier = 1;
    } else if (TIER2_CRAFT_HOSTS.some((d) => hostMatches(host, d))) {
        if (!foundryMatched && !(ctx.isArabic && hasArabicSignal)) return null;
        tier = 3;
    } else {
        return null;
    }

    if (!isFontPresentationPage(cleanTitle, cleanPage, host, ctx.foundryHost)) return null;

    const matchInfo = hasStrictFontTitleMatch(cleanTitle, cleanPage, ctx.famTokens, ctx.famSet);
    if (!matchInfo.matched) return null;

    let score = 0;
    if (tier === 0) {
        // Tier 0: Official Foundry host (140-149; Adobe specimen_images_data uses 150-155)
        score = clamp(
            140 + (isColorSource ? 5 : 0) + (matchInfo.exactTitleLead ? 2 : 0) + (foundryMatched ? 2 : 0),
            140,
            149
        );
    } else if (tier === 1) {
        // Tier 1: Official commercial font stores & major foundries (105-135)
        const storeBoost = /\/images\/pim\//i.test(cleanImg)
            ? 12
            : /myfonts\.com|youworkforthem\.com|fontspring\.com|creativemarket\.com/i.test(host)
              ? 6
              : 0;
        score = clamp(
            105 +
                (isColorSource ? 15 : 0) +
                storeBoost +
                (matchInfo.exactTitleLead ? 3 : 0) +
                (foundryMatched ? 3 : 0) +
                (ctx.isArabic && hasArabicSignal ? 3 : 0) +
                (ctx.isArabic && ARABIC_FOUNDRY_HOSTS.some((d) => hostMatches(host, d)) ? 3 : 0),
            105,
            135
        );
    } else if (tier === 2) {
        // Tier 2: Dedicated Behance typeface presentations (66-99)
        const glyphTablePenalty =
            /\b(glyphs?|character\s*set|character\s*map|charset|charmap|alphabet\s*chart|unicode\s*chart)\b/i.test(
                `${cleanTitle} ${cleanImg}`
            )
                ? -15
                : 0;
        score = clamp(
            75 +
                (isColorSource ? 15 : 0) +
                (/specimen|font\s*family|typeface/i.test(cleanTitle) ? 4 : 0) +
                (matchInfo.exactTitleLead ? 3 : 0) +
                (foundryMatched ? 2 : 0) +
                glyphTablePenalty,
            66,
            99
        );
    } else {
        // Tier 3: Craft marketplaces (45-65)
        score = clamp(
            50 + (isColorSource ? 10 : 0) + (matchInfo.exactTitleLead ? 3 : 0) + (foundryMatched ? 2 : 0),
            45,
            65
        );
    }

    return {
        url: cleanImg,
        score,
        trustTier: tier,
        isColorSource,
        host,
        source: sourceTag,
        fallbacks: cleanFallbackList(fallbackUrls, cleanImg),
    };
}

// ==================== PROVIDER 1: ADOBE FONTS DIRECT ====================

function getAdobeSlugCandidates(ctx) {
    const out = [];
    const add = (s) => {
        const clean = slugifyFamily(s);
        if (clean && !out.includes(clean)) out.push(clean);
    };
    if (ctx.slug) add(ctx.slug);
    if (ctx.familySlug) add(ctx.familySlug);
    for (const s of [...out]) {
        if (s.includes("-sans-arabic")) {
            add(s.replace(/-sans-arabic/g, "-arabic"));
        }
    }
    return out.slice(0, 3);
}

/**
 * Deduplicates Adobe Fonts asset URLs by basename `<id>`.
 * Prefers `800x400/<id>.<ext>` as primary (fast Browse load) and stores full-res `<id>.<ext>`
 * in `fallbacks[primary]` when both exist.
 */
function dedupeAdobeAssets(urls) {
    const groups = new Map();
    const order = [];
    for (const raw of urls || []) {
        const u = String(raw || "").trim();
        if (!/^https:\/\/assets\.fonts\.adobe\.com\//i.test(u)) continue;
        if (isBadImageUrl(u) || isExcludedSiteUrl(u)) continue;
        const m = u.match(/^https:\/\/assets\.fonts\.adobe\.com\/(800x400\/)?([^/?#]+)\.(webp|jpe?g|png)(?:\?.*)?$/i);
        if (!m) continue;
        const isSmall = Boolean(m[1]);
        const id = m[2];
        if (!groups.has(id)) {
            groups.set(id, { small: null, full: null });
            order.push(id);
        }
        const entry = groups.get(id);
        if (isSmall && !entry.small) entry.small = u;
        if (!isSmall && !entry.full) entry.full = u;
    }

    const outUrls = [];
    const fallbacks = {};
    for (const id of order) {
        const entry = groups.get(id);
        const primary = entry.small || entry.full;
        if (!primary) continue;
        outUrls.push(primary);
        if (entry.small && entry.full && entry.small !== entry.full) {
            fallbacks[primary] = [entry.full];
        }
    }
    return { urls: outUrls, fallbacks };
}

/**
 * Extracts and JSON-parses an array value strictly after `"<keyName>": [...]`
 * using a balanced-bracket scanner respecting JSON string escapes.
 */
function extractJsonArrayAfterKey(html, keyName = "specimen_images_data") {
    const parseFrom = (text) => {
        const re = new RegExp(`"${keyName}"\\s*:\\s*\\[`);
        const m = re.exec(text);
        if (!m) return null;
        const start = m.index + m[0].length - 1;
        let depth = 0;
        let inStr = false;
        let escaped = false;
        for (let i = start; i < text.length; i++) {
            const ch = text[i];
            if (inStr) {
                if (escaped) escaped = false;
                else if (ch === "\\") escaped = true;
                else if (ch === '"') inStr = false;
                continue;
            }
            if (ch === '"') {
                inStr = true;
                continue;
            }
            if (ch === "[") depth++;
            else if (ch === "]") {
                depth--;
                if (depth === 0) {
                    const slice = text.slice(start, i + 1);
                    try {
                        const arr = JSON.parse(slice);
                        return Array.isArray(arr) ? arr : null;
                    } catch {
                        return null;
                    }
                }
            }
        }
        return null;
    };

    const s = String(html || "");
    const direct = parseFrom(s);
    if (direct) return direct;
    if (s.includes("&quot;")) {
        return parseFrom(decodeHtmlEntities(s)) || [];
    }
    return [];
}

/**
 * Strict Adobe Fonts parser (v2.1 Fix 1):
 * Extracts ONLY entries inside `"specimen_images_data":[...]`.
 * NEVER reads `"profile_image_url"`, `"logo_url"`, or page-wide asset URLs.
 */
function parseAdobeFontsAssets(html, ctx, pageUrl = "") {
    const s = String(html || "");
    if (!s) return { urls: [], fallbacks: {}, titleMatched: false };
    const titleM = s.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = decodeHtmlEntities(titleM ? titleM[1] : "").replace(/\s*\|\s*Adobe Fonts\s*$/i, "").trim();
    const matchInfo = hasStrictFontTitleMatch(title, pageUrl, ctx.famTokens, ctx.famSet);
    if (!matchInfo.matched) {
        return { urls: [], fallbacks: {}, titleMatched: false };
    }

    const items = extractJsonArrayAfterKey(s, "specimen_images_data");
    if (!Array.isArray(items) || items.length === 0) {
        return { urls: [], fallbacks: {}, titleMatched: true };
    }

    const isValidAdobeAsset = (u) =>
        typeof u === "string" &&
        /^https:\/\/assets\.fonts\.adobe\.com\//i.test(u) &&
        !/susi_light_modal_bg|afwebcdn\.fonts\.adobe\.com/i.test(u) &&
        !isBadImageUrl(u) &&
        !isExcludedSiteUrl(u);

    const outUrls = [];
    const fallbacks = {};
    const seen = new Set();

    for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const key = typeof item.key === "string" ? item.key.trim() : "";
        const candidates = [
            item.url_largest,
            item.thumbnail_url,
            key ? `https://assets.fonts.adobe.com/800x400/${key}.webp` : "",
            item.url,
        ];
        const primary = candidates.find(isValidAdobeAsset);
        if (!primary) continue;
        const dedupeKey = key || imageStemKey(primary) || primary.toLowerCase();
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        outUrls.push(primary);

        const fb = typeof item.url === "string" && isValidAdobeAsset(item.url) && item.url !== primary ? item.url : "";
        if (fb) {
            fallbacks[primary] = [fb];
        }
    }

    return { urls: outUrls, fallbacks, titleMatched: true };
}

async function fetchAdobeFontsDirect(ctx, opts = {}) {
    if (isProviderCoolingDown("adobe")) {
        return { candidates: [], fallbacks: {}, source: "adobe_direct", ok: false, throttled: true };
    }
    const slugs = getAdobeSlugCandidates(ctx);
    for (const slug of slugs) {
        const pageUrl = `https://fonts.adobe.com/fonts/${encodeURIComponent(slug)}`;
        const res = await politeFetchProvider("adobe", pageUrl, { timeoutMs: 6000, fetchFn: opts.fetchFn });
        if (res.skipped || res.rateLimited) {
            return { candidates: [], fallbacks: {}, source: "adobe_direct", ok: false, throttled: true };
        }
        if (res.status === 404) {
            continue; // Normal miss for a slug not hosted on Adobe Fonts
        }
        if (res.error || !res.ok || !res.text) {
            if (res.error) recordProviderResult("adobe", { error: true });
            continue;
        }
        if (detectChallengeHtml(res.text, 0)) {
            recordProviderResult("adobe", { challenge: true });
            return { candidates: [], fallbacks: {}, source: "adobe_direct", ok: false, throttled: true };
        }
        const parsed = parseAdobeFontsAssets(res.text, ctx, pageUrl);
        if (parsed.titleMatched && parsed.urls.length > 0) {
            recordProviderResult("adobe", { ok: true });
            const candidates = parsed.urls.map((url, idx) => ({
                url,
                score: clamp(155 - idx, 145, 155),
                trustTier: 0,
                isColorSource: true,
                host: "fonts.adobe.com",
                source: "adobe_direct",
                fallbacks: parsed.fallbacks[url] || [],
            }));
            return { candidates, fallbacks: parsed.fallbacks, source: "adobe_direct", ok: true, throttled: false };
        }
    }
    return { candidates: [], fallbacks: {}, source: "adobe_direct", ok: true, throttled: false };
}

// ==================== PROVIDER 2: FOUNDRY DIRECT ====================

function extractMetaContent(html, attrName, attrVal) {
    const re = new RegExp(
        `<meta[^>]+${attrName}=["']${attrVal}["'][^>]+content=["']([^"']+)["']|<meta[^>]+content=["']([^"']+)["'][^>]+${attrName}=["']${attrVal}["']`,
        "i"
    );
    const m = html.match(re);
    return decodeHtmlEntities(m ? m[1] || m[2] || "" : "").trim();
}

function parseFoundryHtml(html, foundryUrl, ctx) {
    const s = String(html || "");
    if (!s || !foundryUrl || isExcludedSiteUrl(foundryUrl) || isExcludedBlogUrl(foundryUrl)) {
        return { candidates: [], fallbacks: {}, titleMatched: false };
    }
    const titleM = s.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const pageTitle = decodeHtmlEntities(titleM ? titleM[1] : "").trim();
    const ogTitle = extractMetaContent(s, "property", "og:title");
    const twTitle = extractMetaContent(s, "name", "twitter:title");

    const titleMatch =
        hasStrictFontTitleMatch(pageTitle, foundryUrl, ctx.famTokens, ctx.famSet).matched ||
        hasStrictFontTitleMatch(ogTitle, foundryUrl, ctx.famTokens, ctx.famSet).matched ||
        hasStrictFontTitleMatch(twTitle, foundryUrl, ctx.famTokens, ctx.famSet).matched;

    if (!titleMatch) {
        return { candidates: [], fallbacks: {}, titleMatched: false };
    }

    const host = extractHost(foundryUrl);
    const rawImgs = [];
    const pushImg = (raw, score) => {
        const norm = normalizeHttpUrl(raw, foundryUrl);
        if (!norm || !/^https:\/\//i.test(norm)) return;
        if (/\.(?:svg|ico|gif)(?:\?|$)/i.test(norm)) return;
        if (isExcludedSiteUrl(norm) || isBadImageUrl(norm)) return;
        rawImgs.push({ url: norm, score });
    };

    const ogImg = extractMetaContent(s, "property", "og:image");
    const twImg = extractMetaContent(s, "name", "twitter:image");
    if (ogImg) pushImg(ogImg, 145);
    if (twImg) pushImg(twImg, 143);

    const slugNeedles = [ctx.familySlug, ctx.slug].filter((x) => x && x.length >= 3);
    for (const m of s.matchAll(/<img\b[^>]*>/gi)) {
        const tag = m[0];
        const srcM = tag.match(/\b(?:src|data-src)=["']([^"']+)["']/i);
        if (!srcM) continue;
        const altM = tag.match(/\balt=["']([^"']*)["']/i);
        const alt = decodeHtmlEntities(altM ? altM[1] : "").toLowerCase();
        const srcRaw = srcM[1];
        const srcLow = srcRaw.toLowerCase();
        const matchesFamily =
            slugNeedles.some((sl) => srcLow.includes(sl)) ||
            (alt && hasStrictFontTitleMatch(alt, "", ctx.famTokens, ctx.famSet).matched);
        if (matchesFamily) {
            pushImg(srcRaw, 140);
        }
    }

    const seen = new Set();
    const candidates = [];
    for (const item of rawImgs) {
        const stem = imageStemKey(item.url) || item.url.toLowerCase();
        if (seen.has(stem)) continue;
        seen.add(stem);
        candidates.push({
            url: item.url,
            score: clamp(
                item.score + (ctx.isArabic && ARABIC_FOUNDRY_HOSTS.some((d) => hostMatches(host, d)) ? 3 : 0),
                140,
                149
            ),
            trustTier: 0,
            isColorSource: true,
            host,
            source: "foundry_direct",
            fallbacks: [],
        });
        if (candidates.length >= 6) break;
    }

    return { candidates, fallbacks: {}, titleMatched: true };
}

async function fetchFoundryDirect(ctx, opts = {}) {
    if (!ctx.foundryUrl || !ctx.foundryHost || isExcludedSiteUrl(ctx.foundryUrl) || isExcludedBlogUrl(ctx.foundryUrl)) {
        return { candidates: [], fallbacks: {}, source: "foundry_direct", ok: true, throttled: false, skipped: true };
    }
    if (isProviderCoolingDown("foundry")) {
        return { candidates: [], fallbacks: {}, source: "foundry_direct", ok: false, throttled: true };
    }
    const res = await politeFetchProvider("foundry", ctx.foundryUrl, { timeoutMs: 6000, fetchFn: opts.fetchFn });
    if (res.skipped || res.rateLimited) {
        return { candidates: [], fallbacks: {}, source: "foundry_direct", ok: false, throttled: true };
    }
    if (res.error || !res.ok || !res.text) {
        return { candidates: [], fallbacks: {}, source: "foundry_direct", ok: false, throttled: false };
    }
    if (detectChallengeHtml(res.text, 0)) {
        recordProviderResult("foundry", { challenge: true });
        return { candidates: [], fallbacks: {}, source: "foundry_direct", ok: false, throttled: true };
    }
    const parsed = parseFoundryHtml(res.text, ctx.foundryUrl, ctx);
    if (parsed.titleMatched && parsed.candidates.length > 0) {
        recordProviderResult("foundry", { ok: true });
    }
    return {
        candidates: parsed.candidates,
        fallbacks: parsed.fallbacks,
        source: "foundry_direct",
        ok: true,
        throttled: false,
    };
}

// ==================== PROVIDER 3: DUCKDUCKGO IMAGES JSON ====================

function parseDdgResults(jsonObj, ctx) {
    const results = Array.isArray(jsonObj?.results) ? jsonObj.results : [];
    const candidates = [];
    const fallbacks = {};

    for (const item of results) {
        if (!item || typeof item !== "object") continue;
        const imgUrl = item.image || "";
        const pageUrl = item.url || "";
        const title = item.title || "";
        const thumbUrl = item.thumbnail || "";
        const scored = scoreAndFilterCandidate(
            {
                imgUrl,
                pageUrl,
                title,
                w: item.width,
                h: item.height,
                fallbackUrls: thumbUrl ? [thumbUrl] : [],
            },
            ctx,
            "ddg_search"
        );
        if (!scored) continue;
        candidates.push(scored);
        if (scored.fallbacks.length > 0) {
            fallbacks[scored.url] = scored.fallbacks;
        }
    }

    candidates.sort((a, b) => b.score - a.score);
    return { candidates, fallbacks, rawCount: results.length };
}

async function fetchDdgImages(query, ctx, opts = {}) {
    if (isProviderCoolingDown("ddg")) {
        return { candidates: [], fallbacks: {}, source: "ddg_search", ok: false, throttled: true, rawCount: 0 };
    }
    const initUrl = `https://duckduckgo.com/?q=${encodeURIComponent(query)}&iax=images&ia=images`;
    const r1 = await politeFetchProvider("ddg", initUrl, { timeoutMs: 8000, fetchFn: opts.fetchFn });
    if (r1.skipped || r1.rateLimited) {
        return { candidates: [], fallbacks: {}, source: "ddg_search", ok: false, throttled: true, rawCount: 0 };
    }
    // v2.1 Fix 4: Treat DDG HTTP 202 (challenge/anti-burst page) as throttled immediately without wasting r2
    if (r1.status === 202) {
        recordProviderResult("ddg", { rateLimited: true });
        return { candidates: [], fallbacks: {}, source: "ddg_search", ok: false, throttled: true, rawCount: 0 };
    }
    if (r1.error || !r1.ok || !r1.text) {
        if (r1.error) recordProviderResult("ddg", { error: true });
        return { candidates: [], fallbacks: {}, source: "ddg_search", ok: false, throttled: false, rawCount: 0 };
    }
    const vqdMatch = r1.text.match(/vqd=['"]?([0-9a-zA-Z_-]+)/);
    if (!vqdMatch) {
        if (detectChallengeHtml(r1.text, 0)) {
            recordProviderResult("ddg", { challenge: true });
            return { candidates: [], fallbacks: {}, source: "ddg_search", ok: false, throttled: true, rawCount: 0 };
        }
        recordProviderResult("ddg", { rawEmpty: true });
        return { candidates: [], fallbacks: {}, source: "ddg_search", ok: false, throttled: true, rawCount: 0 };
    }

    const apiUrl = `https://duckduckgo.com/i.js?l=us-en&o=json&q=${encodeURIComponent(query)}&vqd=${encodeURIComponent(
        vqdMatch[1]
    )}&f=,,,&p=1`;
    const r2 = await politeFetchProvider("ddg", apiUrl, {
        timeoutMs: 8000,
        fetchFn: opts.fetchFn,
        headers: {
            Referer: "https://duckduckgo.com/",
            Accept: "application/json",
        },
    });
    if (r2.skipped || r2.rateLimited) {
        return { candidates: [], fallbacks: {}, source: "ddg_search", ok: false, throttled: true, rawCount: 0 };
    }
    if (r2.error || !r2.ok || !r2.text) {
        if (r2.error) recordProviderResult("ddg", { error: true });
        return { candidates: [], fallbacks: {}, source: "ddg_search", ok: false, throttled: false, rawCount: 0 };
    }

    let jsonObj = null;
    try {
        jsonObj = JSON.parse(r2.text);
    } catch {
        if (detectChallengeHtml(r2.text, 0)) {
            recordProviderResult("ddg", { challenge: true });
        } else {
            recordProviderResult("ddg", { rawEmpty: true });
        }
        return { candidates: [], fallbacks: {}, source: "ddg_search", ok: false, throttled: true, rawCount: 0 };
    }

    const parsed = parseDdgResults(jsonObj, ctx);
    if (parsed.rawCount === 0) {
        recordProviderResult("ddg", { rawEmpty: true });
        return { ...parsed, source: "ddg_search", ok: false, throttled: true };
    }
    recordProviderResult("ddg", { ok: true });
    return { ...parsed, source: "ddg_search", ok: true, throttled: false };
}

// ==================== PROVIDER 4: YANDEX IMAGES ====================

function parseYandexHtml(html, ctx) {
    const s = String(html || "");
    const candidates = [];
    const fallbacks = {};
    let rawCount = 0;

    // Primary schema: data-state="..." containing initialState.serpList.items.entities
    for (const m of s.matchAll(/data-state="([^"]+)"/g)) {
        let obj = null;
        try {
            obj = JSON.parse(decodeHtmlEntities(m[1]));
        } catch {
            continue;
        }
        const entities = obj?.initialState?.serpList?.items?.entities;
        if (!entities || typeof entities !== "object") continue;
        for (const ent of Object.values(entities)) {
            if (!ent || typeof ent !== "object") continue;
            rawCount += 1;
            const vd = ent.viewerData || {};
            const imgUrl = ent.origUrl || vd.img_href || vd.preview?.[0]?.url || "";
            const pageUrl = ent.snippet?.url || vd.snippet?.url || "";
            const title = ent.snippet?.title || ent.alt || vd.snippet?.title || "";
            const thumbUrl = ent.image || vd.thumb?.url || "";
            const dupList = Array.isArray(vd.dups) ? vd.dups : Array.isArray(ent.dups) ? ent.dups : [];
            const dupUrls = dupList
                .map((d) => (typeof d === "string" ? d : d?.url || d?.origin?.url || ""))
                .filter(Boolean);
            const rawFbs = [];
            if (dupUrls[0]) rawFbs.push(dupUrls[0]);
            if (thumbUrl) rawFbs.push(thumbUrl);

            const scored = scoreAndFilterCandidate(
                {
                    imgUrl,
                    pageUrl,
                    title,
                    w: ent.origWidth || ent.width || 0,
                    h: ent.origHeight || ent.height || 0,
                    fallbackUrls: rawFbs,
                },
                ctx,
                "yandex_search"
            );
            if (!scored) continue;
            candidates.push(scored);
            if (scored.fallbacks.length > 0) {
                fallbacks[scored.url] = scored.fallbacks;
            }
        }
    }

    // Secondary legacy schema fallback: data-bem='{"serp-item":{...}}'
    if (rawCount === 0) {
        for (const m of s.matchAll(/data-bem=['"]([^'"]*serp-item[^'"]*)['"]/gi)) {
            let obj = null;
            try {
                obj = JSON.parse(decodeHtmlEntities(m[1]));
            } catch {
                continue;
            }
            const item = obj?.["serp-item"];
            if (!item || typeof item !== "object") continue;
            rawCount += 1;
            const preview0 = Array.isArray(item.preview) ? item.preview[0] : null;
            const dup0 = Array.isArray(item.dups) ? item.dups[0] : null;
            const imgUrl = item.img_href || preview0?.url || "";
            const pageUrl = item.snippet?.url || "";
            const title = item.snippet?.title || item.alt || "";
            const thumbUrl = item.thumb?.url || "";
            const rawFbs = [];
            if (dup0?.url) rawFbs.push(dup0.url);
            if (thumbUrl) rawFbs.push(thumbUrl);

            const scored = scoreAndFilterCandidate(
                {
                    imgUrl,
                    pageUrl,
                    title,
                    w: preview0?.w || 0,
                    h: preview0?.h || 0,
                    fallbackUrls: rawFbs,
                },
                ctx,
                "yandex_search"
            );
            if (!scored) continue;
            candidates.push(scored);
            if (scored.fallbacks.length > 0) {
                fallbacks[scored.url] = scored.fallbacks;
            }
        }
    }

    candidates.sort((a, b) => b.score - a.score);
    return { candidates, fallbacks, rawCount };
}

async function fetchYandexImages(query, ctx, opts = {}) {
    if (isProviderCoolingDown("yandex")) {
        return { candidates: [], fallbacks: {}, source: "yandex_search", ok: false, throttled: true, rawCount: 0 };
    }
    const url = `https://yandex.com/images/search?text=${encodeURIComponent(query)}`;
    const res = await politeFetchProvider("yandex", url, { timeoutMs: 8000, fetchFn: opts.fetchFn });
    if (res.skipped || res.rateLimited) {
        return { candidates: [], fallbacks: {}, source: "yandex_search", ok: false, throttled: true, rawCount: 0 };
    }
    if (res.error || !res.ok || !res.text) {
        if (res.error) recordProviderResult("yandex", { error: true });
        return { candidates: [], fallbacks: {}, source: "yandex_search", ok: false, throttled: false, rawCount: 0 };
    }

    const parsed = parseYandexHtml(res.text, ctx);
    if (detectChallengeHtml(res.text, parsed.rawCount)) {
        recordProviderResult("yandex", { challenge: true });
        return { candidates: [], fallbacks: {}, source: "yandex_search", ok: false, throttled: true, rawCount: 0 };
    }
    if (parsed.rawCount === 0) {
        recordProviderResult("yandex", { rawEmpty: true });
        return { ...parsed, source: "yandex_search", ok: false, throttled: true };
    }
    recordProviderResult("yandex", { ok: true });
    return { ...parsed, source: "yandex_search", ok: true, throttled: false };
}

// ==================== PROVIDER 5: BING IMAGES ====================

function parseBingHtml(html, ctx, colorOnly = true) {
    const s = String(html || "");
    const sourceTag = colorOnly ? "bing_color" : "bing_bw_fallback";
    const candidates = [];
    const fallbacks = {};
    let rawCount = 0;

    for (const m of s.matchAll(/m="(\{[^"]+\})"/g)) {
        let obj = null;
        try {
            obj = JSON.parse(decodeHtmlUrl(m[1]));
        } catch {
            continue;
        }
        rawCount += 1;
        const imgUrl = obj.murl || "";
        const pageUrl = obj.purl || "";
        const title = obj.t || "";
        const turl = obj.turl || "";

        const scored = scoreAndFilterCandidate(
            {
                imgUrl,
                pageUrl,
                title,
                w: obj.w || 0,
                h: obj.h || 0,
                fallbackUrls: turl ? [turl] : [],
            },
            ctx,
            sourceTag
        );
        if (!scored) continue;
        candidates.push(scored);
        if (scored.fallbacks.length > 0) {
            fallbacks[scored.url] = scored.fallbacks;
        }
    }

    candidates.sort((a, b) => b.score - a.score);
    return { candidates, fallbacks, rawCount, source: sourceTag };
}

async function fetchBingImages(query, ctx, colorOnly = true, opts = {}) {
    const sourceTag = colorOnly ? "bing_color" : "bing_bw_fallback";
    if (isProviderCoolingDown("bing")) {
        return { candidates: [], fallbacks: {}, source: sourceTag, ok: false, throttled: true, rawCount: 0 };
    }
    const colorParam = colorOnly ? "&qft=+filterui:color2-color&form=IRFLTR" : "&form=HDRSC2";
    const url = `https://www.bing.com/images/search?q=${encodeURIComponent(query)}${colorParam}`;
    const res = await politeFetchProvider("bing", url, { timeoutMs: 8000, fetchFn: opts.fetchFn });
    if (res.skipped || res.rateLimited) {
        return { candidates: [], fallbacks: {}, source: sourceTag, ok: false, throttled: true, rawCount: 0 };
    }
    if (res.error || !res.ok || !res.text) {
        if (res.error) recordProviderResult("bing", { error: true });
        return { candidates: [], fallbacks: {}, source: sourceTag, ok: false, throttled: false, rawCount: 0 };
    }

    const parsed = parseBingHtml(res.text, ctx, colorOnly);
    if (detectChallengeHtml(res.text, parsed.rawCount)) {
        recordProviderResult("bing", { challenge: true });
        return { candidates: [], fallbacks: {}, source: sourceTag, ok: false, throttled: true, rawCount: 0 };
    }
    if (parsed.rawCount === 0) {
        recordProviderResult("bing", { rawEmpty: true });
        return { ...parsed, ok: false, throttled: true };
    }
    recordProviderResult("bing", { ok: true });
    return { ...parsed, ok: true, throttled: false };
}

module.exports = {
    USER_AGENT,
    PROVIDER_NAMES,
    PROVIDER_MIN_GAP_MS,
    COOLDOWN_RATE_LIMIT_MS,
    COOLDOWN_SOFT_BLOCK_MS,
    COOLDOWN_DDG_INITIAL_MS,
    COOLDOWN_DDG_MAX_MS,
    BEHANCE_PLACEHOLDER_FINGERPRINTS,
    COLOR_VERIFIED_SOURCES,
    TIER1_PROMO_HOSTS,
    TIER2_CRAFT_HOSTS,
    ARABIC_FOUNDRY_HOSTS,
    EXCLUDED_FOUNDRY_HOSTS,
    EXCLUDED_BLOG_HOSTS,
    normalizeKey,
    slugifyFamily,
    tokenizeWords,
    decodeHtmlEntities,
    decodeHtmlUrl,
    normalizeHttpUrl,
    extractHost,
    hostMatches,
    imageStemKey,
    isExcludedSiteUrl,
    isExcludedBlogUrl,
    isBehanceCdnUrl,
    isColorVerifiedSource,
    isBadImageUrl,
    getBehanceFallbackUrls,
    verifyBehanceCandidateUrl,
    resolveVerifiedBehanceCandidate,
    hasStrictFontTitleMatch,
    isFontPresentationPage,
    buildFontContext,
    scoreAndFilterCandidate,
    extractJsonArrayAfterKey,
    detectChallengeHtml,
    getProviderStates,
    resetProviderStates,
    isProviderCoolingDown,
    recordProviderResult,
    politeFetchProvider,
    getAdobeSlugCandidates,
    dedupeAdobeAssets,
    parseAdobeFontsAssets,
    fetchAdobeFontsDirect,
    parseFoundryHtml,
    fetchFoundryDirect,
    parseDdgResults,
    fetchDdgImages,
    parseYandexHtml,
    fetchYandexImages,
    parseBingHtml,
    fetchBingImages,
};
