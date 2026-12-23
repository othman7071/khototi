#!/usr/bin/env node
'use strict';

/**
 * Phase U3 — Local Arabic Anchor Picker Tool
 * Zero-dependency Node HTTP server displaying all ~1,451 Arabic fonts with
 * their pre-rendered HarfBuzz specimen PNGs from catalog-builder/cache/specimens/.
 *
 * Usage:
 *   node catalog-builder/src/arabic_anchor_picker.js [--port=4173]
 *
 * Keyboard shortcuts:
 *   1-9, 0   Assign canonical Arabic style (1=naskh .. 0=display-arabic)
 *   U        Remove anchor label (untag)
 *   J / Down Next font
 *   K / Up   Previous font
 *   Ctrl+S   Save atomically to vault_snapshots/arabic_anchors_v3.json
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..', '..');
const SPECIMENS_DIR = path.join(ROOT, 'catalog-builder', 'cache', 'specimens');
const METRICS_PATH = path.join(ROOT, 'vault_snapshots', 'font_metrics_v2.json');
const VLM_V3_PATH = path.join(ROOT, 'vault_snapshots', 'vlm_labels_v3.jsonl');
const VLM_V2_PATH = path.join(ROOT, 'vault_snapshots', 'vlm_labels_v2.jsonl');
const CATALOG_PATH = path.join(ROOT, 'vault_snapshots', 'catalog_master.json.gz');
const ANCHORS_PATH = path.join(ROOT, 'vault_snapshots', 'arabic_anchors_v3.json');

const STYLES = [
  { id: 'naskh', key: '1', label: 'Naskh', ar: 'نسخ' },
  { id: 'modern-sans', key: '2', label: 'Modern Sans', ar: 'عصري مبسط' },
  { id: 'kufi', key: '3', label: 'Kufi', ar: 'كوفي' },
  { id: 'ruqah', key: '4', label: "Ruq'ah", ar: 'رقعة' },
  { id: 'thuluth', key: '5', label: 'Thuluth', ar: 'ثلث' },
  { id: 'diwani', key: '6', label: 'Diwani', ar: 'ديواني' },
  { id: 'nastaliq', key: '7', label: 'Nastaliq', ar: 'نستعليق' },
  { id: 'maghribi', key: '8', label: 'Maghribi', ar: 'مغربي' },
  { id: 'freehand', key: '9', label: 'Freehand', ar: 'حر ويدوي' },
  { id: 'display-arabic', key: '0', label: 'Display', ar: 'عناوين' },
];
const STYLE_IDS = STYLES.map((s) => s.id);
const STYLE_SET = new Set(STYLE_IDS);

function parsePort() {
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith('--port=')) {
      const n = Number(arg.slice(7));
      if (Number.isInteger(n) && n > 0 && n < 65536) return n;
    }
  }
  return Number(process.env.PORT || 4173);
}

function loadJsonlMap(filePath) {
  const map = new Map();
  if (!fs.existsSync(filePath)) return map;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (obj && obj.canonicalId) map.set(obj.canonicalId, obj);
    } catch {
      // Skip malformed line
    }
  }
  return map;
}

function loadFamilyNames() {
  const map = new Map();
  if (!fs.existsSync(CATALOG_PATH)) return map;
  const raw = zlib.gunzipSync(fs.readFileSync(CATALOG_PATH));
  const cat = JSON.parse(raw.toString('utf8'));
  const fonts = cat && Array.isArray(cat.fonts) ? cat.fonts : cat;
  if (Array.isArray(fonts)) {
    for (const row of fonts) {
      const cid = row && (row.canonicalId || row.id);
      if (cid) map.set(cid, row.family || row.name || cid);
    }
  } else if (fonts && typeof fonts === 'object') {
    for (const [cid, row] of Object.entries(fonts)) {
      map.set(cid, (row && (row.family || row.name)) || cid);
    }
  }
  return map;
}

function loadAnchorsFile() {
  if (!fs.existsSync(ANCHORS_PATH)) {
    return {
      version: 'u3_v1',
      generatedAt: new Date().toISOString(),
      styles: STYLE_IDS,
      counts: Object.fromEntries(STYLE_IDS.map((s) => [s, 0])),
      total: 0,
      anchors: {},
    };
  }
  return JSON.parse(fs.readFileSync(ANCHORS_PATH, 'utf8'));
}

function buildFontDataset() {
  const metrics = JSON.parse(fs.readFileSync(METRICS_PATH, 'utf8'));
  const v3Map = loadJsonlMap(VLM_V3_PATH);
  const v2Map = loadJsonlMap(VLM_V2_PATH);
  const familyMap = loadFamilyNames();
  const specimens = new Set(
    fs.existsSync(SPECIMENS_DIR) ? fs.readdirSync(SPECIMENS_DIR) : []
  );

  const items = [];
  for (const [cid, m] of Object.entries(metrics)) {
    if (!m || !m.supportsArabic) continue;
    const pngName = `${cid}.png`;
    if (!specimens.has(pngName)) continue;
    const r3 = v3Map.get(cid);
    const r2 = v2Map.get(cid);
    items.push({
      id: cid,
      family: familyMap.get(cid) || cid,
      v3Style: r3 && Array.isArray(r3.arabicStyles) ? r3.arabicStyles[0] || null : null,
      v3Conf: r3 && typeof r3.confidence === 'number' ? Number(r3.confidence.toFixed(2)) : null,
      v2Style: r2 && Array.isArray(r2.arabicStyles) ? r2.arabicStyles[0] || null : null,
      contrastRatio: typeof m.contrastRatio === 'number' ? Number(m.contrastRatio.toFixed(2)) : null,
      xHeightRatio: typeof m.xHeightRatio === 'number' ? Number(m.xHeightRatio.toFixed(2)) : null,
      supportsPersian: !!m.supportsPersian,
      supportsUrdu: !!m.supportsUrdu,
      hasWorkingTashkeel: !!m.hasWorkingTashkeel,
    });
  }

  items.sort((a, b) => a.family.localeCompare(b.family));
  return items;
}

function writeAnchorsAtomic(incomingAnchors) {
  const existing = loadAnchorsFile();
  const cleanAnchors = {};
  const counts = Object.fromEntries(STYLE_IDS.map((s) => [s, 0]));

  for (const cid of Object.keys(incomingAnchors || {}).sort()) {
    const entry = incomingAnchors[cid];
    if (!entry || !STYLE_SET.has(entry.arabicStyle)) continue;
    const rec = {
      arabicStyle: entry.arabicStyle,
      source: entry.source || 'human_anchor',
      confidence: typeof entry.confidence === 'number' ? entry.confidence : 1.0,
      family: entry.family || cid,
    };
    if (typeof entry.dinoSim === 'number') rec.dinoSim = entry.dinoSim;
    cleanAnchors[cid] = rec;
    counts[rec.arabicStyle] += 1;
  }

  const payload = {
    version: existing.version || 'u3_v1',
    generatedAt: existing.generatedAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    styles: STYLE_IDS,
    counts,
    total: Object.keys(cleanAnchors).length,
    diagnostics: existing.diagnostics || undefined,
    anchors: cleanAnchors,
  };

  const tmpPath = `${ANCHORS_PATH}.tmp`;
  const fd = fs.openSync(tmpPath, 'w');
  try {
    fs.writeFileSync(fd, JSON.stringify(payload, null, 2), 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, ANCHORS_PATH);
  return payload;
}

const HTML_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Khototi — Arabic Anchor Picker (U3)</title>
<style>
  :root {
    --bg: #f6f6f5;
    --surface: #ffffff;
    --surface-2: #efefec;
    --border: #dcdcd7;
    --ink: #171715;
    --muted: #666660;
    --accent: #171715;
    --accent-ink: #ffffff;
    --badge-bg: #e9e9e4;
    --saved: #25633b;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #111110;
      --surface: #181816;
      --surface-2: #22221f;
      --border: #30302b;
      --ink: #f1f1ed;
      --muted: #9e9e95;
      --accent: #f1f1ed;
      --accent-ink: #111110;
      --badge-bg: #272723;
      --saved: #68b885;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--ink);
    font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  header {
    position: sticky; top: 0; z-index: 20;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    padding: 10px 16px;
    display: flex; flex-direction: column; gap: 8px;
  }
  .top-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  h1 { margin: 0; font-size: 14px; font-weight: 600; letter-spacing: -0.01em; margin-right: 6px; }
  input[type="search"] {
    height: 30px; padding: 0 10px; min-width: 220px;
    border: 1px solid var(--border); border-radius: 6px;
    background: var(--bg); color: var(--ink); outline: none;
  }
  select, button {
    height: 30px; padding: 0 10px;
    border: 1px solid var(--border); border-radius: 6px;
    background: var(--surface); color: var(--ink);
    font: inherit; cursor: pointer;
  }
  button.primary {
    background: var(--accent); color: var(--accent-ink); border-color: var(--accent); font-weight: 600;
  }
  button:hover { background: var(--surface-2); }
  button.primary:hover { opacity: 0.9; }
  .spacer { flex: 1; }
  .status { font-size: 12px; color: var(--muted); }
  .status.saved { color: var(--saved); font-weight: 600; }
  .chips { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }
  .chip {
    display: inline-flex; align-items: center; gap: 5px;
    padding: 3px 8px; border-radius: 999px;
    border: 1px solid var(--border); background: var(--surface);
    color: var(--ink); font-size: 12px; cursor: pointer; user-select: none;
  }
  .chip .k { font-family: ui-monospace, monospace; opacity: 0.6; font-size: 11px; }
  .chip .n { font-variant-numeric: tabular-nums; font-weight: 600; }
  .chip.active { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }
  main { padding: 14px 16px 40px; max-width: 1500px; margin: 0 auto; }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(360px, 1fr));
    gap: 10px;
  }
  .card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    overflow: hidden;
    display: flex; flex-direction: column;
    transition: border-color 120ms ease;
  }
  .card.selected { border-color: var(--ink); box-shadow: 0 0 0 1px var(--ink); }
  .card.anchored { border-left: 3px solid var(--ink); }
  .specimen {
    background: #ffffff;
    border-bottom: 1px solid var(--border);
    display: flex; align-items: center; justify-content: center;
    height: 118px; overflow: hidden; padding: 6px;
  }
  .specimen img { max-width: 100%; max-height: 100%; object-fit: contain; display: block; }
  .meta { padding: 8px 10px; display: flex; flex-direction: column; gap: 5px; }
  .meta-top { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
  .family { font-weight: 600; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .badges { display: flex; gap: 4px; flex-wrap: wrap; align-items: center; font-size: 11px; color: var(--muted); }
  .badge { padding: 1px 6px; border-radius: 4px; background: var(--badge-bg); color: var(--ink); font-weight: 500; }
  .badge.anchor { background: var(--accent); color: var(--accent-ink); }
  .style-bar { display: flex; flex-wrap: wrap; gap: 3px; }
  .sbtn {
    height: 22px; padding: 0 6px; font-size: 11px; border-radius: 4px;
    border: 1px solid var(--border); background: var(--bg); color: var(--ink);
  }
  .sbtn.on { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); font-weight: 600; }
  .sbtn.clear { color: var(--muted); }
  .pager { display: flex; gap: 8px; align-items: center; justify-content: center; margin-top: 16px; color: var(--muted); }
  .hint { font-size: 11px; color: var(--muted); }
</style>
</head>
<body>
<header>
  <div class="top-row">
    <h1>Arabic Anchor Picker · U3</h1>
    <input id="q" type="search" placeholder="Search family or id..." />
    <select id="filter">
      <option value="all">All Arabic fonts</option>
      <option value="anchored">Anchored only</option>
      <option value="untagged">Untagged only</option>
      <option value="disagree">v3 ≠ v2</option>
    </select>
    <select id="vlmFilter">
      <option value="">Any VLM style</option>
    </select>
    <span class="hint">Keys: 1–9, 0 assign · U untag · J/K navigate · Ctrl+S save</span>
    <span class="spacer"></span>
    <span id="status" class="status">Loading…</span>
    <button id="saveBtn" class="primary">Save Anchors</button>
  </div>
  <div class="chips" id="chips"></div>
</header>
<main>
  <div class="grid" id="grid"></div>
  <div class="pager">
    <button id="prevPage">Prev</button>
    <span id="pageInfo"></span>
    <button id="nextPage">Next</button>
  </div>
</main>
<script>
const PAGE_SIZE = 48;
let STYLES = [];
let ALL_FONTS = [];
let ANCHORS = {};
let ACTIVE_STYLE = '';
let FILTER = 'all';
let VLM_FILTER = '';
let QUERY = '';
let PAGE = 0;
let FILTERED = [];
let SELECTED_IDX = 0;
let DIRTY = false;

const elQ = document.getElementById('q');
const elFilter = document.getElementById('filter');
const elVlm = document.getElementById('vlmFilter');
const elChips = document.getElementById('chips');
const elGrid = document.getElementById('grid');
const elStatus = document.getElementById('status');
const elSave = document.getElementById('saveBtn');
const elPageInfo = document.getElementById('pageInfo');

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

function getCounts() {
  const c = {};
  for (const s of STYLES) c[s.id] = 0;
  for (const v of Object.values(ANCHORS)) {
    if (v && c[v.arabicStyle] !== undefined) c[v.arabicStyle]++;
  }
  return c;
}

function renderChips() {
  const counts = getCounts();
  const total = Object.keys(ANCHORS).length;
  let html = '<button class="chip ' + (ACTIVE_STYLE === '' ? 'active' : '') + '" data-style="">All <span class="n">' + total + '</span></button>';
  for (const s of STYLES) {
    const active = ACTIVE_STYLE === s.id ? 'active' : '';
    html += '<button class="chip ' + active + '" data-style="' + s.id + '">' +
      '<span class="k">' + s.key + '</span>' + escapeHtml(s.label) +
      ' <span class="n">' + (counts[s.id] || 0) + '</span></button>';
  }
  elChips.innerHTML = html;
  for (const btn of elChips.querySelectorAll('.chip')) {
    btn.onclick = () => {
      ACTIVE_STYLE = btn.dataset.style;
      if (ACTIVE_STYLE) FILTER = 'anchored', elFilter.value = 'anchored';
      PAGE = 0;
      SELECTED_IDX = 0;
      applyFilters();
    };
  }
}

function applyFilters() {
  const q = QUERY.trim().toLowerCase();
  FILTERED = ALL_FONTS.filter((f) => {
    const anc = ANCHORS[f.id];
    if (ACTIVE_STYLE && (!anc || anc.arabicStyle !== ACTIVE_STYLE)) return false;
    if (FILTER === 'anchored' && !anc) return false;
    if (FILTER === 'untagged' && anc) return false;
    if (FILTER === 'disagree' && f.v3Style === f.v2Style) return false;
    if (VLM_FILTER && f.v3Style !== VLM_FILTER) return false;
    if (q && !f.family.toLowerCase().includes(q) && !f.id.toLowerCase().includes(q)) return false;
    return true;
  });
  const maxPage = Math.max(0, Math.ceil(FILTERED.length / PAGE_SIZE) - 1);
  if (PAGE > maxPage) PAGE = maxPage;
  renderChips();
  renderGrid();
  updateStatus();
}

function updateStatus(msg, saved) {
  if (msg) {
    elStatus.textContent = msg;
    elStatus.className = saved ? 'status saved' : 'status';
    return;
  }
  const total = Object.keys(ANCHORS).length;
  elStatus.textContent = FILTERED.length + ' shown · ' + total + ' anchored' + (DIRTY ? ' · unsaved changes' : '');
  elStatus.className = DIRTY ? 'status' : 'status saved';
}

function setAnchor(font, styleId) {
  if (!styleId) {
    delete ANCHORS[font.id];
  } else {
    ANCHORS[font.id] = {
      arabicStyle: styleId,
      source: 'human_anchor',
      confidence: 1.0,
      family: font.family,
    };
  }
  DIRTY = true;
  renderChips();
  renderGrid();
  updateStatus();
}

function renderGrid() {
  const start = PAGE * PAGE_SIZE;
  const slice = FILTERED.slice(start, start + PAGE_SIZE);
  if (SELECTED_IDX >= slice.length) SELECTED_IDX = Math.max(0, slice.length - 1);

  elGrid.innerHTML = slice.map((f, i) => {
    const anc = ANCHORS[f.id];
    const cls = ['card'];
    if (anc) cls.push('anchored');
    if (i === SELECTED_IDX) cls.push('selected');
    const btns = STYLES.map((s) => {
      const on = anc && anc.arabicStyle === s.id ? 'on' : '';
      return '<button class="sbtn ' + on + '" data-id="' + escapeHtml(f.id) + '" data-style="' + s.id + '">' +
        s.key + ' ' + escapeHtml(s.label) + '</button>';
    }).join('');
    const clearBtn = anc ? '<button class="sbtn clear" data-id="' + escapeHtml(f.id) + '" data-style="">U Clear</button>' : '';
    const badges = [
      anc ? '<span class="badge anchor">' + escapeHtml(anc.arabicStyle) + ' · ' + escapeHtml(anc.source || 'anchor') + '</span>' : '',
      f.v3Style ? '<span class="badge">7B: ' + escapeHtml(f.v3Style) + (f.v3Conf !== null ? ' (' + f.v3Conf + ')' : '') + '</span>' : '',
      f.v2Style ? '<span class="badge">3B: ' + escapeHtml(f.v2Style) + '</span>' : '',
      f.contrastRatio !== null ? '<span>cn=' + f.contrastRatio + '</span>' : '',
    ].filter(Boolean).join('');

    return '<article class="' + cls.join(' ') + '" data-idx="' + i + '">' +
      '<div class="specimen"><img loading="lazy" src="/specimen/' + encodeURIComponent(f.id) + '.png" alt="' + escapeHtml(f.family) + '" /></div>' +
      '<div class="meta">' +
        '<div class="meta-top"><span class="family" title="' + escapeHtml(f.id) + '">' + escapeHtml(f.family) + '</span></div>' +
        '<div class="badges">' + badges + '</div>' +
        '<div class="style-bar">' + btns + clearBtn + '</div>' +
      '</div></article>';
  }).join('');

  for (const card of elGrid.querySelectorAll('.card')) {
    card.onclick = (e) => {
      if (e.target.closest('button')) return;
      SELECTED_IDX = Number(card.dataset.idx);
      for (const c of elGrid.querySelectorAll('.card')) c.classList.remove('selected');
      card.classList.add('selected');
    };
  }
  for (const btn of elGrid.querySelectorAll('.sbtn')) {
    btn.onclick = () => {
      const font = ALL_FONTS.find((x) => x.id === btn.dataset.id);
      if (!font) return;
      const st = btn.dataset.style;
      const cur = ANCHORS[font.id];
      setAnchor(font, cur && cur.arabicStyle === st ? '' : st);
    };
  }
  const pages = Math.max(1, Math.ceil(FILTERED.length / PAGE_SIZE));
  elPageInfo.textContent = 'Page ' + (PAGE + 1) + ' / ' + pages;
}

async function saveAnchors() {
  elSave.disabled = true;
  updateStatus('Saving…', false);
  try {
    const res = await fetch('/api/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ anchors: ANCHORS }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || 'Save failed');
    ANCHORS = data.anchors || ANCHORS;
    DIRTY = false;
    updateStatus('Saved ' + data.total + ' anchors', true);
  } catch (err) {
    updateStatus('Error: ' + err.message, false);
  } finally {
    elSave.disabled = false;
  }
}

elQ.oninput = () => { QUERY = elQ.value; PAGE = 0; SELECTED_IDX = 0; applyFilters(); };
elFilter.onchange = () => { FILTER = elFilter.value; if (FILTER !== 'anchored') ACTIVE_STYLE = ''; PAGE = 0; SELECTED_IDX = 0; applyFilters(); };
elVlm.onchange = () => { VLM_FILTER = elVlm.value; PAGE = 0; SELECTED_IDX = 0; applyFilters(); };
elSave.onclick = saveAnchors;
document.getElementById('prevPage').onclick = () => { if (PAGE > 0) { PAGE--; SELECTED_IDX = 0; renderGrid(); } };
document.getElementById('nextPage').onclick = () => {
  const maxPage = Math.max(0, Math.ceil(FILTERED.length / PAGE_SIZE) - 1);
  if (PAGE < maxPage) { PAGE++; SELECTED_IDX = 0; renderGrid(); }
};

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault();
    saveAnchors();
    return;
  }
  if (document.activeElement === elQ) return;
  const start = PAGE * PAGE_SIZE;
  const curFont = FILTERED[start + SELECTED_IDX];
  if (e.key === 'j' || e.key === 'ArrowDown') {
    SELECTED_IDX = Math.min(PAGE_SIZE - 1, FILTERED.length - start - 1, SELECTED_IDX + 1);
    renderGrid();
    return;
  }
  if (e.key === 'k' || e.key === 'ArrowUp') {
    SELECTED_IDX = Math.max(0, SELECTED_IDX - 1);
    renderGrid();
    return;
  }
  if (!curFont) return;
  if (e.key.toLowerCase() === 'u') {
    setAnchor(curFont, '');
    return;
  }
  const hit = STYLES.find((s) => s.key === e.key);
  if (hit) {
    const cur = ANCHORS[curFont.id];
    setAnchor(curFont, cur && cur.arabicStyle === hit.id ? '' : hit.id);
  }
});

async function init() {
  const res = await fetch('/api/data');
  const data = await res.json();
  STYLES = data.styles;
  ALL_FONTS = data.fonts;
  ANCHORS = data.anchors || {};
  for (const s of STYLES) {
    const opt = document.createElement('option');
    opt.value = s.id;
    opt.textContent = '7B: ' + s.label;
    elVlm.appendChild(opt);
  }
  applyFilters();
}
init().catch((err) => updateStatus('Load error: ' + err.message, false));
</script>
</body>
</html>`;

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function main() {
  const port = parsePort();
  console.log('[arabic-anchor-picker] Loading Arabic dataset...');
  const fonts = buildFontDataset();
  console.log(`[arabic-anchor-picker] Loaded ${fonts.length} Arabic fonts with rendered HarfBuzz PNGs.`);

  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url || '/', `http://127.0.0.1:${port}`);
    const pathname = urlObj.pathname;

    if (req.method === 'GET' && pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(HTML_PAGE);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/data') {
      const anchorData = loadAnchorsFile();
      sendJson(res, 200, {
        styles: STYLES,
        fonts,
        anchors: anchorData.anchors || {},
        counts: anchorData.counts || {},
        total: anchorData.total || 0,
      });
      return;
    }

    if (req.method === 'GET' && pathname.startsWith('/specimen/')) {
      const name = path.basename(decodeURIComponent(pathname.slice('/specimen/'.length)));
      if (!name.endsWith('.png')) {
        res.writeHead(400);
        res.end('Bad specimen path');
        return;
      }
      const filePath = path.join(SPECIMENS_DIR, name);
      if (!filePath.startsWith(SPECIMENS_DIR) || !fs.existsSync(filePath)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Cache-Control': 'public, max-age=86400',
      });
      fs.createReadStream(filePath).pipe(res);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/save') {
      const chunks = [];
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > 10 * 1024 * 1024) {
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const saved = writeAnchorsAtomic(body.anchors || {});
          sendJson(res, 200, {
            ok: true,
            total: saved.total,
            counts: saved.counts,
            anchors: saved.anchors,
          });
        } catch (err) {
          sendJson(res, 400, { ok: false, error: err.message });
        }
      });
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  server.listen(port, '127.0.0.1', () => {
    console.log(`[arabic-anchor-picker] Serving http://127.0.0.1:${port}`);
    console.log(`[arabic-anchor-picker] Anchors file: ${ANCHORS_PATH}`);
  });
}

if (require.main === module) {
  main();
}
