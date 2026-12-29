const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const AdmZip = require("adm-zip");
const paths = require("./paths");
const vaultStore = require("./vaultStore");
const snapshotSync = require("./snapshotSync");
const adobeBridge = require("./adobeBridge");

function getCollectionsMetaPath() {
    const vp = paths.getPaths();
    return path.join(vp.VAULT_DATA_DIR, "collections_meta.json");
}

function loadCollectionsMeta() {
    const metaPath = getCollectionsMetaPath();
    if (!fs.existsSync(metaPath)) return {};
    try {
        const raw = JSON.parse(fs.readFileSync(metaPath, "utf8"));
        return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    } catch {
        return {};
    }
}

function saveCollectionsMeta(metaObj) {
    const metaPath = getCollectionsMetaPath();
    paths.ensureDir(path.dirname(metaPath));
    const tmp = `${metaPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(metaObj || {}, null, 2), "utf8");
    fs.renameSync(tmp, metaPath);
}

function readDownloadsState() {
    try {
        const vp = paths.getPaths();
        const fp = path.join(vp.VAULT_DATA_DIR, "v8_downloads_state.json");
        if (!fs.existsSync(fp)) return {};
        return JSON.parse(fs.readFileSync(fp, "utf8")) || {};
    } catch {
        return {};
    }
}

function sanitizeRoles(rawRoles, validFamilyIds) {
    const out = {};
    if (!rawRoles || typeof rawRoles !== "object") return out;
    const validSet = new Set((validFamilyIds || []).map(String));
    for (const [fid, role] of Object.entries(rawRoles)) {
        const cleanFid = String(fid);
        const cleanRole = String(role || "").trim();
        if (cleanRole && validSet.has(cleanFid)) {
            out[cleanFid] = cleanRole;
        }
    }
    return out;
}

const DEFAULT_PALETTE = ["#111111", "#444444", "#888888", "#F4F4F2"];
const DEFAULT_TYPE_SCALE = { h1: 48, h2: 24, body: 15, arabic: 20 };

function sanitizePalette(rawPalette) {
    if (!Array.isArray(rawPalette) || rawPalette.length === 0) {
        return DEFAULT_PALETTE.slice();
    }
    const hexRe = /^#[0-9a-fA-F]{3,8}$/;
    const out = [];
    for (const item of rawPalette) {
        const clean = String(item || "").trim();
        if (hexRe.test(clean)) {
            out.push(clean.toUpperCase());
            if (out.length >= 4) break;
        }
    }
    return out.length > 0 ? out : DEFAULT_PALETTE.slice();
}

function clampScaleValue(val, fallback, min, max) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.round(n)));
}

function sanitizeTypeScale(rawScale) {
    const src = rawScale && typeof rawScale === "object" ? rawScale : {};
    return {
        h1: clampScaleValue(src.h1, DEFAULT_TYPE_SCALE.h1, 18, 120),
        h2: clampScaleValue(src.h2, DEFAULT_TYPE_SCALE.h2, 14, 72),
        body: clampScaleValue(src.body, DEFAULT_TYPE_SCALE.body, 10, 32),
        arabic: clampScaleValue(src.arabic, DEFAULT_TYPE_SCALE.arabic, 12, 48),
    };
}

function normalizeCollectionRecord(col, metaEntry = null) {
    const id = String(col.id);
    const name = String(col.name || "").trim();
    const familyIds = Array.isArray(col.familyIds) ? Array.from(new Set(col.familyIds.map(String).filter(Boolean))) : [];
    const createdAt = col.createdAt || new Date().toISOString();
    const description = String(
        col.description !== undefined ? col.description : (metaEntry?.description ?? "")
    ).trim();
    const mergedRoles = col.roles !== undefined ? col.roles : (metaEntry?.roles || {});
    const roles = sanitizeRoles(mergedRoles, familyIds);
    const palette = sanitizePalette(col.palette !== undefined ? col.palette : metaEntry?.palette);
    const typeScale = sanitizeTypeScale(col.typeScale !== undefined ? col.typeScale : metaEntry?.typeScale);
    const updatedAt = col.updatedAt || metaEntry?.updatedAt || createdAt;
    return {
        id,
        name,
        description,
        familyIds,
        roles,
        palette,
        typeScale,
        createdAt,
        updatedAt,
    };
}

function readNormalizedCollections() {
    const cfg = vaultStore.loadConfig();
    const rawList = Array.isArray(cfg.collections) ? cfg.collections : [];
    const metaMap = loadCollectionsMeta();
    return rawList
        .filter((c) => c && c.id && c.name)
        .map((c) => normalizeCollectionRecord(c, metaMap[String(c.id)] || null));
}

function persistNormalizedCollections(collections) {
    const normalized = collections
        .filter((c) => c && c.id && c.name)
        .map((c) => normalizeCollectionRecord(c, null));

    const configCollections = normalized.map((c) => ({
        id: c.id,
        name: c.name,
        familyIds: c.familyIds,
        createdAt: c.createdAt,
    }));
    vaultStore.saveConfig({ collections: configCollections });

    const metaMap = {};
    for (const c of normalized) {
        metaMap[c.id] = {
            description: c.description,
            roles: c.roles,
            palette: c.palette,
            typeScale: c.typeScale,
            updatedAt: c.updatedAt,
        };
    }
    saveCollectionsMeta(metaMap);
    return normalized;
}

function buildLookupContext() {
    const db = vaultStore.loadVaultDb();
    const families = Array.isArray(db?.families) ? db.families : [];
    const vaultById = new Map();
    const vaultByCid = new Map();
    const vaultByLowerName = new Map();
    for (const f of families) {
        if (!f) continue;
        if (f.id) vaultById.set(String(f.id), f);
        if (f.canonicalId) vaultByCid.set(String(f.canonicalId), f);
        if (f.family) vaultByLowerName.set(String(f.family).trim().toLowerCase(), f);
    }

    const downloadsState = readDownloadsState();
    const snap = snapshotSync.loadSnapshotData(false);
    return { vaultById, vaultByCid, vaultByLowerName, downloadsState, snap };
}

function filterExistingLocalFaces(faces) {
    if (!Array.isArray(faces)) return [];
    const out = [];
    const seen = new Set();
    for (const fc of faces) {
        if (!fc || !fc.file_path) continue;
        const fp = String(fc.file_path);
        if (/^https?:\/\//i.test(fp) || /^file:\/\//i.test(fp)) continue;
        if (!fs.existsSync(fp)) continue;
        const normPath = path.resolve(fp).toLowerCase();
        if (seen.has(normPath)) continue;
        seen.add(normPath);
        out.push(fc);
    }
    return out;
}

function resolveFamilyInfo(familyIdRaw, ctx) {
    const fid = String(familyIdRaw || "").trim();
    const isV8 = fid.startsWith("v8_");
    const cid = fid.replace(/^v8_/, "");

    const catalogEntry = ctx.snap?.canonicalById?.get(cid) || null;
    const dlRec = ctx.downloadsState[cid] || null;

    let vaultFamily = ctx.vaultById.get(fid) || ctx.vaultByCid.get(cid) || null;
    if (!vaultFamily && dlRec?.vaultFamilyId) {
        vaultFamily = ctx.vaultById.get(String(dlRec.vaultFamilyId)) || null;
    }
    if (!vaultFamily && catalogEntry?.family) {
        vaultFamily = ctx.vaultByLowerName.get(String(catalogEntry.family).trim().toLowerCase()) || null;
    }

    const familyName =
        vaultFamily?.family ||
        dlRec?.family ||
        catalogEntry?.family ||
        fid;

    const foundry =
        vaultFamily?.foundry ||
        dlRec?.foundry ||
        catalogEntry?.foundry ||
        "";

    const vaultLocalFaces = filterExistingLocalFaces(vaultFamily?.faces);
    const dlLocalFaces = filterExistingLocalFaces(dlRec?.faces);
    const localFaces = vaultLocalFaces.length >= dlLocalFaces.length ? vaultLocalFaces : dlLocalFaces;

    const psSet = new Set();
    for (const fc of localFaces) {
        if (fc.ps) psSet.add(String(fc.ps));
    }
    if (psSet.size === 0 && vaultFamily?.postscript) {
        psSet.add(String(vaultFamily.postscript));
    }
    if (psSet.size === 0 && dlRec?.postscript) {
        psSet.add(String(dlRec.postscript));
    }
    if (psSet.size === 0 && catalogEntry) {
        if (Array.isArray(catalogEntry.weightManifest) && catalogEntry.weightManifest.length > 0) {
            for (const wm of catalogEntry.weightManifest) {
                if (wm?.ps) psSet.add(String(wm.ps));
            }
        }
        if (psSet.size === 0 && catalogEntry.slug) {
            psSet.add(String(catalogEntry.slug));
        }
    }

    const scripts = Array.isArray(vaultFamily?.scripts)
        ? vaultFamily.scripts
        : Array.isArray(catalogEntry?.scripts)
            ? catalogEntry.scripts
            : [];
    const supportsArabic = Boolean(
        vaultFamily?.supports_arabic ||
        dlRec?.supports_arabic ||
        scripts.some((s) => /arab/i.test(String(s || ""))) ||
        (Array.isArray(catalogEntry?.arabicStyles) && catalogEntry.arabicStyles.length > 0)
    );
    const supportsLatin = Boolean(
        vaultFamily?.supports_latin ||
        dlRec?.supports_latin ||
        scripts.some((s) => /latin/i.test(String(s || ""))) ||
        !supportsArabic
    );

    const activationDoc =
        localFaces.length > 0
            ? {
                  id: vaultFamily?.id || fid,
                  family: familyName,
                  postscript: localFaces[0]?.ps || vaultFamily?.postscript || dlRec?.postscript || "",
                  script: vaultFamily?.script || (supportsArabic && supportsLatin ? "AR/EN" : supportsArabic ? "AR" : "EN"),
                  supports_arabic: supportsArabic,
                  supports_latin: supportsLatin,
                  faces: localFaces,
              }
            : null;

    return {
        familyId: fid,
        canonicalId: catalogEntry ? cid : (vaultFamily?.canonicalId || (isV8 ? cid : "")),
        isSnapshotRef: isV8 || Boolean(catalogEntry),
        family: familyName,
        foundry,
        supportsArabic,
        supportsLatin,
        localFaces,
        postscripts: Array.from(psSet),
        activationDoc,
        catalogEntry,
    };
}

function listCollections() {
    const collections = readNormalizedCollections();
    return { ok: true, collections };
}

function createCollection(nameOrOpts, descriptionArg = "") {
    const isObj = nameOrOpts && typeof nameOrOpts === "object";
    const cleanName = String(isObj ? nameOrOpts.name : nameOrOpts || "").trim();
    const cleanDesc = String(isObj ? (nameOrOpts.description ?? "") : (descriptionArg ?? "")).trim();
    const palette = sanitizePalette(isObj ? nameOrOpts.palette : undefined);
    const typeScale = sanitizeTypeScale(isObj ? nameOrOpts.typeScale : undefined);

    if (!cleanName) {
        return { ok: false, error: "Collection name is required." };
    }

    const existing = readNormalizedCollections();
    const now = new Date().toISOString();
    const id = `col_${crypto.createHash("md5").update(`${cleanName}|${Date.now()}|${Math.random()}`).digest("hex").slice(0, 8)}`;
    const record = {
        id,
        name: cleanName,
        description: cleanDesc,
        familyIds: [],
        roles: {},
        palette,
        typeScale,
        createdAt: now,
        updatedAt: now,
    };
    const saved = persistNormalizedCollections([...existing, record]);
    try { syncCollectionsToCep(); } catch {}
    return { ok: true, collectionId: id, collection: record, collections: saved };
}

function renameCollection(collectionId, nameOrOpts, descriptionArg) {
    const id = String(collectionId || "").trim();
    if (!id) return { ok: false, error: "Collection ID is required." };

    const isObj = nameOrOpts && typeof nameOrOpts === "object";
    const nextNameRaw = isObj ? nameOrOpts.name : nameOrOpts;
    const hasDesc = isObj ? nameOrOpts.description !== undefined : descriptionArg !== undefined;
    const nextDescRaw = isObj ? nameOrOpts.description : descriptionArg;
    const hasPalette = isObj && nameOrOpts.palette !== undefined;
    const hasTypeScale = isObj && nameOrOpts.typeScale !== undefined;

    const existing = readNormalizedCollections();
    const idx = existing.findIndex((c) => c.id === id);
    if (idx < 0) return { ok: false, error: "Collection not found." };

    const cleanName = nextNameRaw !== undefined ? String(nextNameRaw || "").trim() : existing[idx].name;
    if (!cleanName) return { ok: false, error: "Collection name cannot be empty." };

    const updated = {
        ...existing[idx],
        name: cleanName,
        description: hasDesc ? String(nextDescRaw || "").trim() : existing[idx].description,
        palette: hasPalette ? sanitizePalette(nameOrOpts.palette) : existing[idx].palette,
        typeScale: hasTypeScale ? sanitizeTypeScale(nameOrOpts.typeScale) : existing[idx].typeScale,
        updatedAt: new Date().toISOString(),
    };
    existing[idx] = updated;
    const saved = persistNormalizedCollections(existing);
    try { syncCollectionsToCep(); } catch {}
    return { ok: true, collection: updated, collections: saved };
}

function updateCollection(collectionId, patch = {}) {
    return renameCollection(collectionId, patch && typeof patch === "object" ? patch : {});
}

function deleteCollection(collectionId) {
    const id = String(collectionId || "").trim();
    const existing = readNormalizedCollections();
    const filtered = existing.filter((c) => c.id !== id);
    const saved = persistNormalizedCollections(filtered);
    try { syncCollectionsToCep(); } catch {}
    return { ok: true, collections: saved };
}

function setCollectionMember(collectionId, familyId, addOrOpts = true, roleArg) {
    const id = String(collectionId || "").trim();
    const fid = String(familyId || "").trim();
    if (!id || !fid) return { ok: false, error: "Collection ID and Family ID are required." };

    let add = true;
    let role;
    let roleProvided = false;
    if (addOrOpts && typeof addOrOpts === "object") {
        add = addOrOpts.add !== false;
        if (addOrOpts.role !== undefined) {
            role = String(addOrOpts.role || "").trim();
            roleProvided = true;
        }
    } else {
        add = Boolean(addOrOpts);
        if (roleArg !== undefined) {
            role = String(roleArg || "").trim();
            roleProvided = true;
        }
    }

    const existing = readNormalizedCollections();
    const idx = existing.findIndex((c) => c.id === id);
    if (idx < 0) return { ok: false, error: "Collection not found." };

    const target = { ...existing[idx] };
    const set = new Set(target.familyIds || []);
    const roles = { ...(target.roles || {}) };

    if (add) {
        set.add(fid);
        if (roleProvided) {
            if (role) roles[fid] = role;
            else delete roles[fid];
        }
    } else {
        set.delete(fid);
        delete roles[fid];
    }

    target.familyIds = Array.from(set);
    target.roles = sanitizeRoles(roles, target.familyIds);
    target.updatedAt = new Date().toISOString();
    existing[idx] = target;

    const saved = persistNormalizedCollections(existing);
    try { syncCollectionsToCep(); } catch {}
    return { ok: true, collection: target, collections: saved };
}

function extractActiveSets(status) {
    const activePsSet = new Set();
    const activeFamilyLowerSet = new Set();
    const rawMap = status && status.map && typeof status.map === "object" ? status.map : {};
    for (const [k, v] of Object.entries(rawMap)) {
        if (v && typeof v === "object" && Array.isArray(v.activePostscripts)) {
            if (v.activePostscripts.length > 0) {
                activeFamilyLowerSet.add(String(v.family || k).trim().toLowerCase());
                for (const ps of v.activePostscripts) {
                    if (ps) activePsSet.add(String(ps));
                }
            }
        } else if (v === true && k) {
            activePsSet.add(String(k));
        }
    }
    for (const item of status?.master?.detailed_favorites || []) {
        if (item?.family) {
            activeFamilyLowerSet.add(String(item.family).trim().toLowerCase());
        }
        if (item?.postscript) activePsSet.add(String(item.postscript));
        for (const fc of item?.faces || []) {
            if (fc?.ps) activePsSet.add(String(fc.ps));
        }
    }
    return { activePsSet, activeFamilyLowerSet };
}

function syncCollectionsToCep() {
    const collections = readNormalizedCollections();
    const ctx = buildLookupContext();
    let activePsSet = new Set();
    let activeFamilyLowerSet = new Set();
    try {
        const sets = extractActiveSets(adobeBridge.getActivationStatusMap());
        activePsSet = sets.activePsSet;
        activeFamilyLowerSet = sets.activeFamilyLowerSet;
    } catch {}

    const cepCollections = collections.map((col) => {
        let activeCount = 0;
        const inactiveFamilies = [];
        const families = (col.familyIds || []).map((fid) => {
            const info = resolveFamilyInfo(fid, ctx);
            const isActive = Boolean(
                info.postscripts.some((ps) => activePsSet.has(ps)) ||
                activeFamilyLowerSet.has(String(info.family || "").trim().toLowerCase())
            );
            if (isActive) {
                activeCount++;
            } else {
                inactiveFamilies.push(info.family);
            }
            return {
                familyId: info.familyId,
                family: info.family,
                role: col.roles?.[fid] || "",
                postscripts: info.postscripts,
                active: isActive,
            };
        });
        return {
            id: col.id,
            name: col.name,
            description: col.description || "",
            count: families.length,
            totalMembers: families.length,
            activeCount,
            inactiveFamilies,
            families,
        };
    });

    const payload = {
        version: "1.0.0",
        updated_at: new Date().toISOString(),
        collections: cepCollections,
    };

    paths.ensureDir(paths.ADOBE_SYNC_DIR);
    const outPath = path.join(paths.ADOBE_SYNC_DIR, "collections.json");
    const tmpPath = `${outPath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), "utf8");
    fs.renameSync(tmpPath, outPath);

    return { ok: true, filePath: outPath, collectionsCount: cepCollections.length, payload };
}

function hasDownloadableMirror(catalogEntry) {
    if (!catalogEntry || !Array.isArray(catalogEntry.mirrors)) return false;
    return catalogEntry.mirrors.some((m) => {
        if (!m || !m.url || !/^https?:\/\//i.test(String(m.url))) return false;
        if (m.downloadType === "direct_archive") return true;
        if (m.downloadType !== "external_page") return true;
        return /\.(zip|rar|7z|ttf|otf)(\?|$)/i.test(String(m.url));
    });
}

function canExportCollection(collectionId) {
    const id = String(collectionId || "").trim();
    if (!id) {
        return { ok: false, exportableCount: 0, familyNames: [], error: "Collection ID is required." };
    }
    const collections = readNormalizedCollections();
    const col = collections.find((c) => c.id === id);
    if (!col) {
        return { ok: false, exportableCount: 0, familyNames: [], error: "Collection not found." };
    }

    const ctx = buildLookupContext();
    const familyNames = [];
    for (const fid of col.familyIds || []) {
        const info = resolveFamilyInfo(fid, ctx);
        const isLocal = info.localFaces.length > 0;
        const isDownloadable = Boolean(info.isSnapshotRef && hasDownloadableMirror(info.catalogEntry));
        if (isLocal || isDownloadable) {
            familyNames.push(info.family);
        }
    }

    return {
        ok: true,
        exportableCount: familyNames.length,
        familyNames,
        error: familyNames.length === 0 ? "No local or downloadable font files found in this project." : null,
    };
}

async function ensureLocalFamilyForCollection(fid, ctx) {
    let info = resolveFamilyInfo(fid, ctx);
    if (info.activationDoc && info.localFaces.length > 0) {
        return { ok: true, info, downloadedNow: false };
    }
    if (info.isSnapshotRef && info.canonicalId) {
        try {
            const dlRes = await snapshotSync.downloadMirrorForFont(info.canonicalId, null, false);
            if (dlRes && dlRes.ok) {
                const freshCtx = buildLookupContext();
                info = resolveFamilyInfo(fid, freshCtx);
                if (info.activationDoc && info.localFaces.length > 0) {
                    return { ok: true, info, downloadedNow: true, freshCtx };
                }
            }
            return {
                ok: false,
                info,
                error: dlRes?.error || "Could not download font mirror.",
                externalOnly: Boolean(dlRes?.externalOnly),
            };
        } catch (err) {
            return { ok: false, info, error: err?.message || "Download failed." };
        }
    }
    return { ok: false, info, error: "No local font files available." };
}

async function activateCollection(collectionId, { downloadMissing = false, deactivateOthers = false } = {}) {
    const id = String(collectionId || "").trim();
    const collections = readNormalizedCollections();
    const col = collections.find((c) => c.id === id);
    if (!col) {
        return {
            ok: false,
            error: "Collection not found.",
            collectionId: id,
            activated: 0,
            alreadyActive: 0,
            downloaded: 0,
            deactivated: 0,
            skippedMissing: 0,
            total: 0,
            skipped: [],
            failed: [],
        };
    }

    const familyIds = Array.isArray(col.familyIds) ? col.familyIds : [];
    const statusBefore = adobeBridge.getActivationStatusMap();
    const { activePsSet, activeFamilyLowerSet: activeFamKeys } = extractActiveSets(statusBefore);

    let ctx = buildLookupContext();
    let activatedCount = 0;
    let alreadyActiveCount = 0;
    let downloadedCount = 0;
    let deactivatedCount = 0;
    let skippedMissingCount = 0;
    const skipped = [];
    const failed = [];
    const targetFamilyKeys = new Set();

    for (const fid of familyIds) {
        let info = resolveFamilyInfo(fid, ctx);
        const famKey = String(info.family || "").trim().toLowerCase();

        // Check if already active with local faces present
        const allFacesActive =
            info.localFaces.length > 0 &&
            info.localFaces.every((fc) => fc.ps && activePsSet.has(String(fc.ps)));
        if (allFacesActive || (info.localFaces.length > 0 && famKey && activeFamKeys.has(famKey))) {
            if (famKey) targetFamilyKeys.add(famKey);
            alreadyActiveCount++;
            continue;
        }

        let famDoc = info.activationDoc;
        if (!famDoc || info.localFaces.length === 0) {
            if (!downloadMissing) {
                skippedMissingCount++;
                skipped.push({
                    familyId: fid,
                    family: info.family || fid,
                    reason: "Font not downloaded locally.",
                });
                continue;
            }
            const resolved = await ensureLocalFamilyForCollection(fid, ctx);
            if (resolved.freshCtx) ctx = resolved.freshCtx;
            if (!resolved.ok || !resolved.info?.activationDoc) {
                skippedMissingCount++;
                const entry = {
                    familyId: fid,
                    family: resolved.info?.family || info.family || fid,
                    reason: resolved.error || "Font files unavailable.",
                };
                if (resolved.externalOnly) skipped.push(entry);
                else failed.push(entry);
                continue;
            }
            info = resolved.info;
            famDoc = info.activationDoc;
            if (resolved.downloadedNow) downloadedCount++;
        }

        try {
            await adobeBridge.activateFontFaces(famDoc, null);
            const activeKey = String(famDoc.family || "").trim().toLowerCase();
            if (activeKey) targetFamilyKeys.add(activeKey);
            activatedCount++;
        } catch (err) {
            failed.push({
                familyId: fid,
                family: famDoc.family,
                reason: err?.message || "Activation failed.",
            });
        }
    }

    if (deactivateOthers) {
        const status = adobeBridge.getActivationStatusMap();
        const activeItems = Array.isArray(status?.master?.detailed_favorites)
            ? status.master.detailed_favorites
            : [];
        for (const item of activeItems) {
            const famKey = String(item?.family || "").trim().toLowerCase();
            if (!famKey || targetFamilyKeys.has(famKey)) continue;
            const localMatch = ctx.vaultByLowerName.get(famKey);
            const famDoc = localMatch && Array.isArray(localMatch.faces) && localMatch.faces.length > 0
                ? localMatch
                : { family: item.family, faces: Array.isArray(item.faces) ? item.faces : [] };
            try {
                const deRes = await adobeBridge.deactivateFontFaces(famDoc, null, true);
                if (!deRes || deRes.ok !== false) deactivatedCount++;
            } catch {}
        }
    }

    try { syncCollectionsToCep(); } catch {}
    const finalStatus = adobeBridge.getActivationStatusMap();
    return {
        ok: true,
        collectionId: id,
        activated: activatedCount,
        alreadyActive: alreadyActiveCount,
        downloaded: downloadedCount,
        deactivated: deactivatedCount,
        skippedMissing: skippedMissingCount,
        total: familyIds.length,
        skipped,
        failed,
        map: finalStatus.map,
    };
}

async function deactivateCollection(collectionId) {
    const id = String(collectionId || "").trim();
    const collections = readNormalizedCollections();
    const col = collections.find((c) => c.id === id);
    if (!col) {
        return { ok: false, error: "Collection not found.", collectionId: id, deactivated: [] };
    }

    const ctx = buildLookupContext();
    const status = adobeBridge.getActivationStatusMap();
    const masterByLower = new Map();
    for (const item of status?.master?.detailed_favorites || []) {
        if (item?.family) masterByLower.set(String(item.family).toLowerCase(), item);
    }

    const deactivated = [];
    for (const fid of col.familyIds || []) {
        const info = resolveFamilyInfo(fid, ctx);
        const famKey = String(info.family || "").toLowerCase();
        const masterRec = masterByLower.get(famKey);
        const faces = info.localFaces.length > 0
            ? info.localFaces
            : (Array.isArray(masterRec?.faces) ? masterRec.faces : []);
        const famDoc = { family: info.family, faces };
        try {
            const res = await adobeBridge.deactivateFontFaces(famDoc, null, true);
            if (res && res.ok) {
                deactivated.push({
                    familyId: fid,
                    family: info.family,
                    removedCount: res.removedCount || 0,
                });
            }
        } catch {}
    }

    try { syncCollectionsToCep(); } catch {}
    const finalStatus = adobeBridge.getActivationStatusMap();
    return {
        ok: true,
        collectionId: id,
        deactivated,
        map: finalStatus.map,
    };
}

function escapeHtml(str) {
    return String(str || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function sanitizeZipSegment(name, fallback = "font") {
    const clean = String(name || "")
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
        .replace(/\s+/g, "_")
        .replace(/_+/g, "_")
        .replace(/^[._]+|[._]+$/g, "")
        .slice(0, 80);
    return clean || fallback;
}

function inferFontFormatCss(fileName) {
    const ext = path.extname(fileName || "").toLowerCase();
    if (ext === ".otf") return "opentype";
    if (ext === ".woff2") return "woff2";
    if (ext === ".woff") return "woff";
    return "truetype";
}

function encodeZipPathForCssUrl(zipRelPath) {
    return zipRelPath
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
}

function buildEditorialSpecimenHtml(collection, exportedRecords, missingFamilies, exportedAtIso) {
    const palette = sanitizePalette(collection.palette);
    const typeScale = sanitizeTypeScale(collection.typeScale);
    const fontFaceRules = [];
    const inventoryRows = [];
    const specimenBlocks = [];

    for (let i = 0; i < exportedRecords.length; i++) {
        const rec = exportedRecords[i];
        const cssFamily = `KhototiSpec_${i}`;
        const stylesList = [];
        const psList = [];

        for (const f of rec.files) {
            const isItalic = /italic|oblique/i.test(`${f.style} ${f.filename}`);
            const weight = Math.max(100, Math.min(900, Number(f.weightClass) || 400));
            const relUrl = `./${encodeZipPathForCssUrl(f.zipPath)}`;
            const fmt = inferFontFormatCss(f.filename);

            fontFaceRules.push(
                `@font-face {\n` +
                `  font-family: '${cssFamily}';\n` +
                `  src: url('${relUrl}') format('${fmt}');\n` +
                `  font-weight: ${weight};\n` +
                `  font-style: ${isItalic ? "italic" : "normal"};\n` +
                `  font-display: swap;\n` +
                `}`
            );
            stylesList.push(`${f.style || "Regular"} (${weight})`);
            if (f.ps) psList.push(f.ps);
        }

        const uniquePs = Array.from(new Set(psList));
        inventoryRows.push(
            `<tr>` +
            `<td class="cell-strong">${escapeHtml(rec.family)}</td>` +
            `<td>${escapeHtml(rec.role || "—")}</td>` +
            `<td>${escapeHtml(rec.foundry || "—")}</td>` +
            `<td>${escapeHtml(stylesList.slice(0, 6).join(", ") + (stylesList.length > 6 ? ` +${stylesList.length - 6}` : ""))}</td>` +
            `<td class="cell-mono">${escapeHtml(uniquePs.slice(0, 4).join(", ") + (uniquePs.length > 4 ? " …" : "") || "—")}</td>` +
            `</tr>`
        );

        const primaryWeight = rec.files.some((f) => Number(f.weightClass) === 400)
            ? 400
            : (Number(rec.files[0]?.weightClass) || 400);

        const weightSamples = rec.files
            .slice(0, 6)
            .map((f) => {
                const wt = Math.max(100, Math.min(900, Number(f.weightClass) || 400));
                const it = /italic|oblique/i.test(`${f.style} ${f.filename}`);
                const sampleText = rec.supportsArabic
                    ? "تصميم الحروف العربية المتقنة — Editorial Typography 0123456789"
                    : "The quick brown fox jumps over the lazy dog — 0123456789";
                return (
                    `<div class="weight-row">` +
                    `<span class="weight-meta">${escapeHtml(f.style || "Regular")} · ${wt}</span>` +
                    `<div class="weight-sample" dir="${rec.supportsArabic ? "rtl" : "ltr"}" style="font-family:'${cssFamily}',sans-serif;font-weight:${wt};font-style:${it ? "italic" : "normal"}">${escapeHtml(sampleText)}</div>` +
                    `</div>`
                );
            })
            .join("\n");

        const arabicHeroHtml = rec.supportsArabic
            ? `<div class="specimen-hero" dir="rtl" style="font-family:'${cssFamily}',sans-serif;font-weight:${primaryWeight};font-size:${Math.max(24, Math.min(54, typeScale.arabic + 14))}px">الخط العربي هندسةٌ روحانيةٌ ظهرت بآلةٍ جسمانية</div>`
            : "";
        const latinHeroHtml = `<div class="specimen-hero specimen-hero-latin" dir="ltr" style="font-family:'${cssFamily}',sans-serif;font-weight:${primaryWeight};font-size:${Math.max(20, Math.min(48, typeScale.h2 + 2))}px">Typography is the craft of endowing human language with durable visual form.</div>`;
        const arabicColHtml = rec.supportsArabic
            ? `<div class="specimen-col" dir="rtl" style="font-family:'${cssFamily}',sans-serif;font-weight:${primaryWeight};font-size:${typeScale.arabic}px">` +
              `أبجد هوز حطي كلمن سعفص قرشت ثخذ ضظغ — ٠١٢٣٤٥٦٧٨٩<br/>` +
              `توازن الحروف وتناسق المسافات يمنح القارئ تجربة قراءة هادئة وواضحة في العناوين والنصوص الطويلة على حد سواء.` +
              `</div>`
            : "";
        const latinColHtml = `<div class="specimen-col" dir="ltr" style="font-family:'${cssFamily}',sans-serif;font-weight:${primaryWeight};font-size:${typeScale.body}px">` +
            `ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789<br/>` +
            `Calm proportions, crisp optical spacing, and clear hierarchy anchor editorial systems across print and digital surfaces.` +
            `</div>`;

        specimenBlocks.push(
            `<section class="specimen-card">` +
            `<div class="specimen-head">` +
            `<div>` +
            `<h2 class="specimen-title">${escapeHtml(rec.family)}</h2>` +
            `<div class="specimen-sub">${escapeHtml([rec.foundry, rec.role, `${rec.files.length} file${rec.files.length === 1 ? "" : "s"}`].filter(Boolean).join(" · "))}</div>` +
            `</div>` +
            `<span class="script-pill">${rec.supportsArabic && rec.supportsLatin ? "AR / EN" : rec.supportsArabic ? "AR" : "EN"}</span>` +
            `</div>` +
            arabicHeroHtml +
            latinHeroHtml +
            `<div class="specimen-grid${rec.supportsArabic ? "" : " specimen-grid-single"}">` +
            arabicColHtml +
            latinColHtml +
            `</div>` +
            `<div class="weights-stack">${weightSamples}</div>` +
            `</section>`
        );
    }

    const paletteSwatchesHtml = palette
        .map(
            (hex) =>
                `<div class="swatch-item">` +
                `<div class="swatch-box" style="background:${escapeHtml(hex)}"></div>` +
                `<span class="swatch-hex">${escapeHtml(hex)}</span>` +
                `</div>`
        )
        .join("\n");

    const missingNotice = missingFamilies.length > 0
        ? `<section class="missing-box"><strong>Not packaged (no local font files available):</strong> ${escapeHtml(missingFamilies.map((m) => m.family || m.familyId).join(", "))}</section>`
        : "";

    const formattedDate = exportedAtIso.slice(0, 10);

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(collection.name)} — Font Specimen</title>
<style>
${fontFaceRules.join("\n\n")}

:root {
  --bg: #ffffff;
  --surface: #fafafa;
  --ink: #111111;
  --muted: #595959;
  --subtle: #8c8c8c;
  --border: #e2e2e2;
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--bg);
  color: var(--ink);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Inter", sans-serif;
  -webkit-font-smoothing: antialiased;
}
.page {
  max-width: 1040px;
  margin: 0 auto;
  padding: 48px 40px 72px;
}
.doc-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 24px;
  padding-bottom: 24px;
  border-bottom: 1px solid var(--ink);
  margin-bottom: 32px;
}
.doc-kicker {
  font-size: 11px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--subtle);
  margin-bottom: 8px;
}
.doc-title {
  margin: 0;
  font-size: 32px;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1.15;
}
.doc-desc {
  margin: 8px 0 0;
  font-size: 14px;
  color: var(--muted);
  max-width: 640px;
  line-height: 1.5;
}
.doc-meta {
  text-align: right;
  font-size: 12px;
  color: var(--muted);
  line-height: 1.6;
  white-space: nowrap;
}
.section-label {
  font-size: 11px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--subtle);
  margin: 0 0 12px;
}
table.inventory {
  width: 100%;
  border-collapse: collapse;
  margin-bottom: 40px;
  font-size: 13px;
}
table.inventory th {
  text-align: left;
  font-weight: 500;
  color: var(--muted);
  padding: 10px 12px;
  border-bottom: 1px solid var(--ink);
  background: var(--surface);
}
table.inventory td {
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
}
.cell-strong { font-weight: 600; }
.cell-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px; color: var(--muted); }
.specimen-card {
  border: 1px solid var(--border);
  padding: 28px 28px 24px;
  margin-bottom: 24px;
  background: var(--bg);
  break-inside: avoid;
}
.specimen-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 20px;
}
.specimen-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
}
.specimen-sub {
  margin-top: 4px;
  font-size: 12px;
  color: var(--muted);
}
.script-pill {
  font-size: 11px;
  letter-spacing: 0.06em;
  padding: 3px 8px;
  border: 1px solid var(--border);
  color: var(--muted);
}
.specimen-hero {
  font-size: 34px;
  line-height: 1.45;
  margin-bottom: 12px;
}
.specimen-hero-latin {
  font-size: 26px;
  line-height: 1.35;
  color: #222222;
  padding-bottom: 18px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 18px;
}
.specimen-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 24px;
  margin-bottom: 18px;
}
.specimen-grid.specimen-grid-single {
  grid-template-columns: 1fr;
}
.brand-kit-bar {
  display: grid;
  grid-template-columns: 1.2fr 1fr;
  gap: 24px;
  padding: 20px 24px;
  border: 1px solid var(--border);
  background: var(--surface);
  margin-bottom: 32px;
}
.swatches-row {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
}
.swatch-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.swatch-box {
  width: 56px;
  height: 36px;
  border: 1px solid var(--border);
}
.swatch-hex {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  color: var(--muted);
}
.scale-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
}
.scale-cell {
  border: 1px solid var(--border);
  background: var(--bg);
  padding: 8px 10px;
}
.scale-label {
  font-size: 10.5px;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--subtle);
}
.scale-val {
  font-size: 15px;
  font-weight: 600;
  margin-top: 2px;
}
.specimen-col {
  font-size: 15px;
  line-height: 1.75;
  color: #262626;
}
.weights-stack {
  border-top: 1px solid var(--border);
  padding-top: 12px;
}
.weight-row {
  display: grid;
  grid-template-columns: 160px 1fr;
  gap: 16px;
  align-items: baseline;
  padding: 6px 0;
  border-bottom: 1px solid #f0f0f0;
}
.weight-row:last-child { border-bottom: none; }
.weight-meta {
  font-size: 11.5px;
  color: var(--subtle);
}
.weight-sample {
  font-size: 18px;
  line-height: 1.45;
}
.missing-box {
  margin-top: 24px;
  padding: 12px 16px;
  border: 1px solid var(--border);
  background: var(--surface);
  font-size: 12.5px;
  color: var(--muted);
}
.doc-footer {
  margin-top: 40px;
  padding-top: 16px;
  border-top: 1px solid var(--border);
  font-size: 11.5px;
  color: var(--subtle);
  display: flex;
  justify-content: space-between;
}
@media print {
  body { background: #ffffff; }
  .page { max-width: none; padding: 14mm 12mm; }
  .specimen-card { break-inside: avoid; page-break-inside: avoid; border-color: #cccccc; }
  table.inventory th { background: #f5f5f5 !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}
@media (max-width: 720px) {
  .specimen-grid { grid-template-columns: 1fr; }
  .brand-kit-bar { grid-template-columns: 1fr; }
  .scale-grid { grid-template-columns: repeat(2, 1fr); }
  .weight-row { grid-template-columns: 1fr; gap: 4px; }
}
</style>
</head>
<body>
  <main class="page">
    <header class="doc-header">
      <div>
        <div class="doc-kicker">Khototi Fonts · Collection Specimen</div>
        <h1 class="doc-title">${escapeHtml(collection.name)}</h1>
        ${collection.description ? `<p class="doc-desc">${escapeHtml(collection.description)}</p>` : ""}
      </div>
      <div class="doc-meta">
        <div>Date: ${escapeHtml(formattedDate)}</div>
        <div>${exportedRecords.length} ${exportedRecords.length === 1 ? "Family" : "Families"}</div>
      </div>
    </header>

    <section class="brand-kit-bar">
      <div>
        <div class="section-label">Brand Kit Palette</div>
        <div class="swatches-row">
          ${paletteSwatchesHtml}
        </div>
      </div>
      <div>
        <div class="section-label">Type Scale</div>
        <div class="scale-grid">
          <div class="scale-cell"><div class="scale-label">H1</div><div class="scale-val">${typeScale.h1}px</div></div>
          <div class="scale-cell"><div class="scale-label">H2</div><div class="scale-val">${typeScale.h2}px</div></div>
          <div class="scale-cell"><div class="scale-label">Body</div><div class="scale-val">${typeScale.body}px</div></div>
          <div class="scale-cell"><div class="scale-label">Arabic</div><div class="scale-val">${typeScale.arabic}px</div></div>
        </div>
      </div>
    </section>

    <h2 class="section-label">Font Inventory</h2>
    <table class="inventory">
      <thead>
        <tr>
          <th>Family</th>
          <th>Role</th>
          <th>Foundry</th>
          <th>Styles</th>
          <th>PostScript Names</th>
        </tr>
      </thead>
      <tbody>
        ${inventoryRows.join("\n") || '<tr><td colspan="5">No packaged fonts.</td></tr>'}
      </tbody>
    </table>

    <h2 class="section-label">Live Specimens</h2>
    ${specimenBlocks.join("\n")}

    ${missingNotice}

    <footer class="doc-footer">
      <span>Generated by Khototi Fonts</span>
      <span>${escapeHtml(exportedAtIso)}</span>
    </footer>
  </main>
</body>
</html>
`;
}

async function exportCollectionPackage(collectionId, destZipPath) {
    const id = String(collectionId || "").trim();
    const outPath = String(destZipPath || "").trim();
    if (!id) return { ok: false, error: "Collection ID is required." };
    if (!outPath) return { ok: false, error: "Destination zip path is required." };

    const collections = readNormalizedCollections();
    const col = collections.find((c) => c.id === id);
    if (!col) return { ok: false, error: "Collection not found." };

    let ctx = buildLookupContext();
    const zip = new AdmZip();
    const usedZipPaths = new Set();
    const exportedRecords = [];
    const exportedFamilies = [];
    const missingFamilies = [];
    const manifestFiles = [];
    let exportedFiles = 0;

    for (const fid of col.familyIds || []) {
        const resolved = await ensureLocalFamilyForCollection(fid, ctx);
        if (resolved.freshCtx) ctx = resolved.freshCtx;

        const info = resolved.info;
        if (!resolved.ok || !info || info.localFaces.length === 0) {
            missingFamilies.push({
                familyId: fid,
                family: info?.family || fid,
                reason: resolved.error || "No local font files available.",
            });
            continue;
        }

        const safeFamilyName = sanitizeZipSegment(info.family, sanitizeZipSegment(fid, "font"));
        const famFiles = [];

        for (const fc of info.localFaces) {
            if (!fc.file_path || !fs.existsSync(fc.file_path)) continue;
            const rawBase = path.basename(fc.file_path);
            const ext = path.extname(rawBase) || fc.ext || ".ttf";
            const stem = sanitizeZipSegment(path.basename(rawBase, path.extname(rawBase)), sanitizeZipSegment(fc.ps || "face"));
            let fileName = `${stem}${ext}`;
            let zipRelPath = `fonts/${safeFamilyName}/${fileName}`;
            let suffix = 2;
            while (usedZipPaths.has(zipRelPath.toLowerCase())) {
                fileName = `${stem}_${suffix}${ext}`;
                zipRelPath = `fonts/${safeFamilyName}/${fileName}`;
                suffix++;
            }
            usedZipPaths.add(zipRelPath.toLowerCase());

            try {
                const data = fs.readFileSync(fc.file_path);
                zip.addFile(zipRelPath, data);
                exportedFiles++;
                const fileMeta = {
                    zipPath: zipRelPath,
                    filename: fileName,
                    ps: fc.ps || "",
                    style: fc.style || "Regular",
                    weightClass: Number(fc.weightClass || 400),
                    sizeBytes: data.length,
                };
                famFiles.push(fileMeta);
                manifestFiles.push({
                    familyId: info.familyId,
                    family: info.family,
                    role: col.roles?.[fid] || "",
                    ...fileMeta,
                });
            } catch {}
        }

        if (famFiles.length === 0) {
            missingFamilies.push({
                familyId: fid,
                family: info.family,
                reason: "Failed to read local font files.",
            });
            continue;
        }

        exportedRecords.push({
            familyId: info.familyId,
            family: info.family,
            role: col.roles?.[fid] || "",
            foundry: info.foundry,
            supportsArabic: info.supportsArabic,
            supportsLatin: info.supportsLatin,
            files: famFiles,
        });
        exportedFamilies.push({
            familyId: info.familyId,
            family: info.family,
            role: col.roles?.[fid] || "",
            filesCount: famFiles.length,
        });
    }

    const exportedAtIso = new Date().toISOString();
    const specimenHtml = buildEditorialSpecimenHtml(col, exportedRecords, missingFamilies, exportedAtIso);
    zip.addFile("specimen.html", Buffer.from(specimenHtml, "utf8"));

    const manifest = {
        version: "1.0.0",
        exportedAt: exportedAtIso,
        collection: {
            id: col.id,
            name: col.name,
            description: col.description || "",
            createdAt: col.createdAt,
            updatedAt: col.updatedAt,
            roles: col.roles || {},
            palette: sanitizePalette(col.palette),
            typeScale: sanitizeTypeScale(col.typeScale),
        },
        summary: {
            exportedFamiliesCount: exportedFamilies.length,
            exportedFilesCount: exportedFiles,
            missingFamiliesCount: missingFamilies.length,
        },
        exportedFamilies,
        missingFamilies,
        files: manifestFiles,
    };
    zip.addFile("manifest.json", Buffer.from(JSON.stringify(manifest, null, 2), "utf8"));

    paths.ensureDir(path.dirname(path.resolve(outPath)));
    const tmpZipPath = `${outPath}.tmp`;
    try {
        zip.writeZip(tmpZipPath);
        fs.renameSync(tmpZipPath, outPath);
    } catch (err) {
        try { if (fs.existsSync(tmpZipPath)) fs.unlinkSync(tmpZipPath); } catch {}
        return { ok: false, error: err?.message || "Failed to write collection zip package." };
    }

    return {
        ok: true,
        zipPath: outPath,
        exportedFamilies,
        exportedCount: exportedFamilies.length,
        exportedFiles,
        missingFamilies,
    };
}

module.exports = {
    listCollections,
    createCollection,
    renameCollection,
    updateCollection,
    deleteCollection,
    setCollectionMember,
    syncCollectionsToCep,
    canExportCollection,
    activateCollection,
    deactivateCollection,
    exportCollectionPackage,
};
