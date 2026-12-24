const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const paths = require("./paths");

const FONT_EXTS = new Set([".zip", ".rar", ".7z", ".ttf", ".otf"]);
const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp"]);

function decodeHtmlEntities(str) {
    return String(str || "")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<[^>]+>/g, "")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&nbsp;/g, " ")
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

function parseTelegramHtmlDate(dateStr) {
    // Example: "21.08.2023 23:47:04 GMT+03:00"
    const m = String(dateStr || "").match(/(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}):(\d{2}):(\d{2})/);
    if (!m) return { iso: null, epoch: 0 };
    const [, dd, mm, yyyy, hh, mi, ss] = m;
    const iso = `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}`;
    const epoch = Math.floor(Date.parse(iso) / 1000) || 0;
    return { iso, epoch };
}

function extractTelegramJsonText(textField) {
    if (!textField) return "";
    if (typeof textField === "string") return textField.trim();
    if (Array.isArray(textField)) {
        return textField.map((part) => (typeof part === "string" ? part : part.text || "")).join("").trim();
    }
    return "";
}

function isLowQualityCaption(txt) {
    const clean = String(txt || "")
        .replace(/https?:\/\/\S+/g, "")
        .replace(/@[a-zA-Z0-9_]+/g, "")
        .replace(/[\u{1F300}-\u{1FAFF}✈️🔺🔻⭐✨❤️👍👏🔥]/gu, "")
        .trim();
    return clean.length < 3;
}

function copyPosterToVault(srcPath, prefixKey) {
    if (!srcPath || !fs.existsSync(srcPath)) return "";
    paths.ensureDir(paths.VAULT_POSTERS_DIR);
    const ext = path.extname(srcPath).toLowerCase() || ".jpg";
    const hash = crypto.createHash("md5").update(`${prefixKey}|${srcPath}`).digest("hex").slice(0, 12);
    const dest = path.join(paths.VAULT_POSTERS_DIR, `tg_${hash}${ext}`);
    if (!fs.existsSync(dest)) {
        fs.copyFileSync(srcPath, dest);
    }
    return dest;
}

/**
 * Parses Telegram Desktop HTML exports (messages.html, messages2.html, ...).
 */
function parseTelegramHtmlExport(exportDir) {
    const htmlFiles = fs
        .readdirSync(exportDir)
        .filter((f) => /^messages\d*\.html$/i.test(f))
        .sort((a, b) => {
            const na = Number((a.match(/\d+/) || ["1"])[0]);
            const nb = Number((b.match(/\d+/) || ["1"])[0]);
            return na - nb;
        });

    if (htmlFiles.length === 0) return [];

    const records = [];
    for (const fileName of htmlFiles) {
        const html = fs.readFileSync(path.join(exportDir, fileName), "utf8");
        const chunks = html.split('<div class="message ');
        for (let i = 1; i < chunks.length; i++) {
            const chunk = chunks[i];
            const headM = chunk.match(/^([^"]+)"\s+id="message(-?\d+)"/);
            if (!headM) continue;
            const cls = headM[1];
            const id = Number(headM[2]);
            if (id <= 0 || cls.includes("service")) continue;

            const dateM = chunk.match(/class="pull_right date details"\s+title="([^"]+)"/);
            const { iso, epoch } = parseTelegramHtmlDate(dateM ? dateM[1] : "");

            const photoM = chunk.match(/href="(photos\/[^"]+)"/i);
            const fileM = chunk.match(/href="(files\/[^"]+)"/i);
            const replyM = chunk.match(/href="#go_to_message(\d+)"/i);
            const textM = chunk.match(/<div class="text">\s*([\s\S]*?)\s*<\/div>/i);

            const photoRel = photoM ? decodeHtmlEntities(photoM[1]) : "";
            const fileRel = fileM ? decodeHtmlEntities(fileM[1]) : "";
            const text = textM ? decodeHtmlEntities(textM[1]) : "";

            records.push({
                id,
                isJoined: cls.includes("joined"),
                groupedId: null,
                replyToId: replyM ? Number(replyM[1]) : null,
                isoDate: iso,
                epoch,
                photoPath: photoRel ? path.join(exportDir, photoRel) : "",
                filePath: fileRel ? path.join(exportDir, fileRel) : "",
                text,
            });
        }
    }

    records.sort((a, b) => a.id - b.id);
    return records;
}

/**
 * Parses Telegram Desktop JSON export (result.json).
 */
function parseTelegramJsonExport(jsonPath) {
    const exportDir = path.dirname(jsonPath);
    const data = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
    const rawMsgs = Array.isArray(data.messages) ? data.messages : [];
    const channelName = data.name || "Telegram Export";

    const records = [];
    for (const msg of rawMsgs) {
        if (!msg || msg.type !== "message") continue;
        const epoch = msg.date_unixtime ? Number(msg.date_unixtime) : Math.floor(Date.parse(msg.date || "") / 1000) || 0;
        const photoRel = msg.photo || "";
        const fileRel = msg.file || "";
        records.push({
            id: Number(msg.id) || 0,
            isJoined: false,
            groupedId: msg.grouped_id || null,
            replyToId: msg.reply_to_message_id ? Number(msg.reply_to_message_id) : null,
            isoDate: msg.date || null,
            epoch,
            photoPath: photoRel ? (path.isAbsolute(photoRel) ? photoRel : path.join(exportDir, photoRel)) : "",
            filePath: fileRel ? (path.isAbsolute(fileRel) ? fileRel : path.join(exportDir, fileRel)) : "",
            text: extractTelegramJsonText(msg.text),
            channelName,
        });
    }
    return { channelName, records };
}

/**
 * Multi-Rule Relational Pairing Engine (Rule A + Rule B + Rule C).
 * Pairs font files with their exact showcase poster & Arabic/English caption.
 */
function pairTelegramRecords(records) {
    const byId = new Map();
    const byGroup = new Map();
    for (const r of records) {
        if (r.id) byId.set(r.id, r);
        if (r.groupedId) {
            if (!byGroup.has(r.groupedId)) byGroup.set(r.groupedId, []);
            byGroup.get(r.groupedId).push(r);
        }
    }

    const fontEntries = [];
    let activeShowcases = [];
    let showcaseConsumedByFont = false;
    let unrelatedTextGap = 0;

    for (let i = 0; i < records.length; i++) {
        const rec = records[i];
        const hasValidPhoto = Boolean(rec.photoPath && fs.existsSync(rec.photoPath));
        const hasFontFile = Boolean(
            rec.filePath &&
            fs.existsSync(rec.filePath) &&
            FONT_EXTS.has(path.extname(rec.filePath).toLowerCase())
        );

        if (hasValidPhoto) {
            if (showcaseConsumedByFont) {
                activeShowcases = [];
                showcaseConsumedByFont = false;
            }
            activeShowcases.push({
                id: rec.id,
                epoch: rec.epoch,
                photoPath: rec.photoPath,
                text: rec.text || "",
            });
            unrelatedTextGap = 0;
        }

        if (!hasFontFile) {
            if (!hasValidPhoto && !isLowQualityCaption(rec.text)) {
                unrelatedTextGap++;
                if (unrelatedTextGap > 4) {
                    activeShowcases = [];
                    showcaseConsumedByFont = false;
                }
            }
            continue;
        }

        unrelatedTextGap = 0;
        const matchedPhotos = [];
        const addPhoto = (p) => {
            if (p && fs.existsSync(p) && !matchedPhotos.includes(p)) {
                matchedPhotos.push(p);
            }
        };

        if (hasValidPhoto) addPhoto(rec.photoPath);
        let matchedCaption = !isLowQualityCaption(rec.text) ? rec.text : "";

        // Rule A1: Same Telegram album grouped_id (collect ALL photos in album)
        if (rec.groupedId && byGroup.has(rec.groupedId)) {
            for (const peer of byGroup.get(rec.groupedId)) {
                addPhoto(peer.photoPath);
                if (!matchedCaption && !isLowQualityCaption(peer.text)) {
                    matchedCaption = peer.text;
                }
            }
        }

        // Rule A2: Explicit reply_to_msg_id
        if (rec.replyToId && byId.has(rec.replyToId)) {
            const parent = byId.get(rec.replyToId);
            addPhoto(parent.photoPath);
            if (!matchedCaption && !isLowQualityCaption(parent.text)) {
                matchedCaption = parent.text;
            }
        }

        // Rule B: Smart Look-Behind Pairing (All consecutive showcase photos N-k..N-1 -> Font in N)
        if (activeShowcases.length > 0) {
            const latest = activeShowcases[activeShowcases.length - 1];
            const idDiff = rec.id - latest.id;
            const timeDiff = Math.abs((rec.epoch || 0) - (latest.epoch || 0));
            const withinWindow = rec.isJoined || idDiff <= 12 || timeDiff <= 180;
            if (withinWindow) {
                for (const sc of activeShowcases) {
                    addPhoto(sc.photoPath);
                    if (!matchedCaption && !isLowQualityCaption(sc.text)) {
                        matchedCaption = sc.text;
                    }
                }
                showcaseConsumedByFont = true;
            }
        }

        // Rule B2: Also peek 1-2 messages ahead if font was posted immediately before its photos
        for (let ahead = 1; ahead <= 2 && i + ahead < records.length; ahead++) {
            const nextRec = records[i + ahead];
            const nextIdDiff = Math.abs(nextRec.id - rec.id);
            const nextTimeDiff = Math.abs((nextRec.epoch || 0) - (rec.epoch || 0));
            if (
                nextRec.photoPath &&
                fs.existsSync(nextRec.photoPath) &&
                (nextRec.isJoined || (nextIdDiff <= 2 && nextTimeDiff <= 120))
            ) {
                addPhoto(nextRec.photoPath);
                if (!matchedCaption && !isLowQualityCaption(nextRec.text)) {
                    matchedCaption = nextRec.text;
                }
            } else {
                break;
            }
        }

        const thumbnails = matchedPhotos
            .map((mp, idx) => copyPosterToVault(mp, `msg_${rec.id}_${idx}`))
            .filter(Boolean);

        fontEntries.push({
            messageId: rec.id,
            isoDate: rec.isoDate,
            filePath: rec.filePath,
            fileName: path.basename(rec.filePath),
            posterPath: thumbnails[0] || "",
            thumbnails,
            caption: matchedCaption || rec.text || "",
            channelName: rec.channelName || "",
        });
    }

    return fontEntries;
}

/**
 * Checks if a folder is a Telegram Desktop export (has result.json or messages*.html).
 */
function loadTelegramExportFromDir(dirPath) {
    if (!fs.existsSync(dirPath)) return null;
    const resultJson = path.join(dirPath, "result.json");
    if (fs.existsSync(resultJson)) {
        const { channelName, records } = parseTelegramJsonExport(resultJson);
        return {
            kind: "telegram-json",
            exportDir: dirPath,
            channelName,
            entries: pairTelegramRecords(records),
        };
    }

    const hasHtml = fs.readdirSync(dirPath).some((f) => /^messages\d*\.html$/i.test(f));
    if (hasHtml) {
        const records = parseTelegramHtmlExport(dirPath);
        return {
            kind: "telegram-html",
            exportDir: dirPath,
            channelName: path.basename(dirPath),
            entries: pairTelegramRecords(records),
        };
    }
    return null;
}

const SHOWCASE_SUBDIR_NAMES = new Set([
    "pics",
    "pic",
    "images",
    "image",
    "img",
    "imgs",
    "preview",
    "previews",
    "poster",
    "posters",
    "specimen",
    "specimens",
    "screenshots",
    "screenshot",
    "thumbs",
    "thumbnails",
    "gallery",
    "samples",
    "sample",
    "covers",
    "cover",
    "renders",
    "mockup",
    "mockups",
]);

const GENERIC_CONTAINER_NAMES = new Set([
    "otf",
    "ttf",
    "fonts",
    "font",
    "desktop",
    "desktop fonts",
    "static",
    "variable",
    "web fonts",
    "webfonts",
    "web_fonts",
    "web fonts & demo",
    "files",
    "opentype",
    "truetype",
    "mac",
    "win",
    "__macosx",
]);

function sortShowcaseImageNames(names) {
    const score = (n) => {
        const low = n.toLowerCase();
        if (/poster|cover|banner|hero/i.test(low)) return 0;
        if (/preview|main|specimen|sample/i.test(low)) return 1;
        if (/^(0?1)\./.test(low)) return 2;
        return 3;
    };
    return names.slice().sort((a, b) => score(a) - score(b) || a.localeCompare(b, undefined, { numeric: true }));
}

function collectValidImagesInDir(dirPath) {
    try {
        const entries = fs.readdirSync(dirPath, { withFileTypes: true });
        const valid = entries
            .filter((e) => {
                if (!e.isFile()) return false;
                const ext = path.extname(e.name).toLowerCase();
                if (!IMAGE_EXTS.has(ext)) return false;
                if (/\.pdf_thumb|favicon|apple-touch|logo-small/i.test(e.name)) return false;
                try {
                    return fs.statSync(path.join(dirPath, e.name)).size >= 4000;
                } catch {
                    return false;
                }
            })
            .map((e) => e.name);
        return sortShowcaseImageNames(valid).map((n) => path.join(dirPath, n));
    } catch {
        return [];
    }
}

function isMultiPackageContainer(dirPath, rootFolder) {
    const normDir = path.resolve(dirPath).toLowerCase();
    if (rootFolder && normDir === path.resolve(rootFolder).toLowerCase()) return true;
    try {
        const entries = fs.readdirSync(dirPath, { withFileTypes: true });
        let nonHelperSubdirs = 0;
        let hasPackGuide = false;
        for (const e of entries) {
            if (e.isFile() && /^guide(\s+all)?\.pdf$/i.test(e.name)) hasPackGuide = true;
            if (!e.isDirectory() || e.name.startsWith(".")) continue;
            const low = e.name.toLowerCase();
            if (!SHOWCASE_SUBDIR_NAMES.has(low) && !GENERIC_CONTAINER_NAMES.has(low)) {
                nonHelperSubdirs++;
            }
        }
        return nonHelperSubdirs >= 3 || (hasPackGuide && nonHelperSubdirs >= 2);
    } catch {
        return false;
    }
}

function isGenericFontSubdirName(dirName) {
    const low = String(dirName || "").toLowerCase().trim();
    return GENERIC_CONTAINER_NAMES.has(low) || SHOWCASE_SUBDIR_NAMES.has(low) || /^creativemarket[-_]/i.test(low);
}

/**
 * Universal Showcase Poster Discovery for Font Packages & Nested Folders:
 * Handles:
 *  - Images directly next to font files (matching filename OR single-font folder)
 *  - CreativeMarket / Foundry layout: `<Package>/<subfolder>/<Font>.otf` + `<Package>/pics|images|previews/*.jpg|png`
 *  - Multi-image showcase sets (returns up to 10 posters sorted with Poster/Cover/01 first)
 * Safeguards against shared collection-level covers (`vol.8/Back.jpg`) poisoning unrelated fonts.
 */
function stripFontWeightTokens(name) {
    return String(name || "")
        .replace(/[-_\s]+(regular|roman|normal|book|medium|semibold|demibold|bold|extrabold|ultrabold|black|heavy|thin|extralight|ultralight|light|italic|oblique|vf|variable|unicode|webfont)$/gi, "")
        .replace(/\.[a-z0-9]{2,4}$/i, "")
        .trim();
}

function findLocalPostersForFont(fontFilePath, rootFolder, folderCache = null, hintFamilyName = "") {
    try {
        const fontDir = path.dirname(fontFilePath);
        const rawBase = path.basename(fontFilePath, path.extname(fontFilePath));
        const normClean = (s) =>
            String(s || "")
                .toLowerCase()
                .replace(/[^a-z0-9\u0600-\u06ff]/gi, "");
        const fontStem = normClean(rawBase);
        const baseFontStem = normClean(stripFontWeightTokens(rawBase));
        const famStem = normClean(hintFamilyName);
        const stemsToMatch = Array.from(new Set([fontStem, baseFontStem, famStem].filter((s) => s.length >= 3)));

        const normRoot = rootFolder ? path.resolve(rootFolder).toLowerCase() : "";
        let cur = fontDir;
        let resolvedPackageName = "";

        for (let depth = 0; depth <= 3; depth++) {
            const normCur = path.resolve(cur).toLowerCase();
            if (normRoot && depth > 0 && normCur === normRoot) break;

            const curName = path.basename(cur);
            if (!isGenericFontSubdirName(curName) && !isMultiPackageContainer(cur, rootFolder)) {
                resolvedPackageName = resolvedPackageName || curName;
            }

            if (folderCache && folderCache.has(normCur)) {
                const cached = folderCache.get(normCur);
                if (cached && cached.thumbnails.length > 0) {
                    return {
                        packageDir: cached.packageDir,
                        packageName: cached.packageName || resolvedPackageName,
                        thumbnails: cached.thumbnails,
                        sourceMap: cached.sourceMap || {},
                    };
                }
            }

            const multiPack = isMultiPackageContainer(cur, rootFolder);
            const candidateImages = [];

            // 1. Collect direct images in `cur`
            const directImgs = collectValidImagesInDir(cur);
            if (multiPack) {
                // On shared container directories, only accept images matching font/family stem cleanly
                if (stemsToMatch.length > 0) {
                    for (const imgPath of directImgs) {
                        const imgRaw = path.basename(imgPath, path.extname(imgPath));
                        const imgStem = normClean(imgRaw);
                        const imgBase = normClean(stripFontWeightTokens(imgRaw));
                        const matched = stemsToMatch.some(
                            (st) =>
                                imgStem === st ||
                                imgBase === st ||
                                (st.length >= 4 && (imgStem.includes(st) || st.includes(imgStem))) ||
                                (imgBase.length >= 4 && st.includes(imgBase))
                        );
                        if (matched) {
                            candidateImages.push(imgPath);
                        }
                    }
                }
            } else {
                candidateImages.push(...directImgs);
            }

            // 2. Collect images inside showcase subfolders (`pics/`, `images/`, etc.), or any non-hidden subfolder if none found
            if (!multiPack) {
                try {
                    const subEntries = fs.readdirSync(cur, { withFileTypes: true }).filter((s) => s.isDirectory() && !s.name.startsWith("."));
                    for (const sub of subEntries) {
                        if (SHOWCASE_SUBDIR_NAMES.has(sub.name.toLowerCase())) {
                            candidateImages.push(...collectValidImagesInDir(path.join(cur, sub.name)));
                        }
                    }
                    if (candidateImages.length === 0) {
                        for (const sub of subEntries) {
                            if (SHOWCASE_SUBDIR_NAMES.has(sub.name.toLowerCase())) continue;
                            candidateImages.push(...collectValidImagesInDir(path.join(cur, sub.name)));
                        }
                    }
                } catch {}
            }

            if (candidateImages.length > 0) {
                const uniqueSrc = Array.from(new Set(candidateImages)).slice(0, 5);
                const copied = [];
                const sourceMap = {};
                uniqueSrc.forEach((srcImg, idx) => {
                    const destImg = copyPosterToVault(srcImg, `${normCur}|${idx}`);
                    if (destImg) {
                        copied.push(destImg);
                        sourceMap[destImg] = path.resolve(srcImg);
                    }
                });
                const pkgName = !isGenericFontSubdirName(curName) ? curName : resolvedPackageName;
                const payload = { packageDir: cur, packageName: pkgName, thumbnails: copied, sourceMap };
                if (folderCache && !multiPack) {
                    folderCache.set(normCur, payload);
                    folderCache.set(path.resolve(fontDir).toLowerCase(), payload);
                }
                if (copied.length > 0) return payload;
            }

            const parent = path.dirname(cur);
            if (!parent || parent === cur) break;
            cur = parent;
        }

        if (folderCache) {
            folderCache.set(path.resolve(fontDir).toLowerCase(), {
                packageDir: "",
                packageName: resolvedPackageName,
                thumbnails: [],
                sourceMap: {},
            });
        }
        return { packageDir: "", packageName: resolvedPackageName, thumbnails: [], sourceMap: {} };
    } catch {
        return { packageDir: "", packageName: "", thumbnails: [], sourceMap: {} };
    }
}

/**
 * Legacy single-poster helper kept for compatibility.
 */
function findSafeLocalPoster(fontFilePath, rootFolder) {
    const res = findLocalPostersForFont(fontFilePath, rootFolder);
    return res.thumbnails[0] || "";
}

module.exports = {
    parseTelegramHtmlExport,
    parseTelegramJsonExport,
    pairTelegramRecords,
    loadTelegramExportFromDir,
    findLocalPostersForFont,
    findSafeLocalPoster,
    copyPosterToVault,
};
