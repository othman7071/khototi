#!/usr/bin/env node
/**
 * Builds local QA fixtures (Section 5.5 of docs/qa/QA_POLISH_PLAN.md).
 * - Always generates corrupt fonts, unicode/emoji/long paths, empty archive, and mini Telegram export
 *   under qa/fixtures/generated/ (git-ignored).
 * - With --with-ofl, also downloads OFL fonts into qa/fixtures/.cache/ (git-ignored).
 */
const fs = require("fs");
const path = require("path");
const AdmZip = require(path.resolve(__dirname, "../../font-vault/node_modules/adm-zip"));

const FIXTURES_DIR = __dirname;
const CACHE_DIR = path.join(FIXTURES_DIR, ".cache");
const GEN_DIR = path.join(FIXTURES_DIR, "generated");

function ensureDir(d) {
    fs.mkdirSync(d, { recursive: true });
}

// 1x1 transparent PNG
const MINI_PNG = Buffer.from(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082",
    "hex"
);

function buildCorruptAndEdgeFixtures() {
    const corruptDir = path.join(GEN_DIR, "corrupt");
    ensureDir(corruptDir);
    fs.writeFileSync(path.join(corruptDir, "zero-byte.ttf"), Buffer.alloc(0));
    fs.writeFileSync(path.join(corruptDir, "truncated.otf"), Buffer.from("OTTO\x00\x01\x00\x00trunc"));
    fs.writeFileSync(path.join(corruptDir, "actually-a-png.ttf"), MINI_PNG);

    // Archive containing no fonts
    const archivesDir = path.join(GEN_DIR, "archives");
    ensureDir(archivesDir);
    const noFontsZip = new AdmZip();
    noFontsZip.addFile("readme.txt", Buffer.from("No fonts in this archive.\n", "utf8"));
    noFontsZip.writeZip(path.join(archivesDir, "no-fonts.zip"));

    // Special paths: Arabic, emoji, spaces, long path
    const arabicDir = path.join(GEN_DIR, "special-paths", "خطوط تجريبية");
    const emojiDir = path.join(GEN_DIR, "special-paths", "Font Pack ✨ Spaces");
    const longSeg = "a".repeat(60);
    const longDir = path.join(GEN_DIR, "special-paths", longSeg, longSeg, longSeg);
    ensureDir(arabicDir);
    ensureDir(emojiDir);
    ensureDir(longDir);
    fs.writeFileSync(path.join(arabicDir, "placeholder.txt"), "Arabic folder fixture\n");
    fs.writeFileSync(path.join(emojiDir, "placeholder.txt"), "Emoji folder fixture\n");
    fs.writeFileSync(path.join(longDir, "placeholder.txt"), "Long path fixture\n");

    // Mini Telegram JSON export skeleton matching telegramExportParser.js
    const tgDir = path.join(GEN_DIR, "mini-telegram-export");
    const tgFiles = path.join(tgDir, "files");
    const tgPhotos = path.join(tgDir, "photos");
    ensureDir(tgFiles);
    ensureDir(tgPhotos);
    fs.writeFileSync(path.join(tgPhotos, "photo_1.png"), MINI_PNG);
    fs.writeFileSync(path.join(tgFiles, "sample_empty.zip"), noFontsZip.toBuffer());
    const resultJson = {
        name: "QA Test Arabic Fonts Channel",
        type: "public_channel",
        id: 999000111,
        messages: [
            {
                id: 101,
                type: "message",
                date: "2026-01-15T12:00:00",
                date_unixtime: "1768478400",
                photo: "photos/photo_1.png",
                text: "QA Sample Showcase Font — خط تجريبي",
            },
            {
                id: 102,
                type: "message",
                date: "2026-01-15T12:00:10",
                date_unixtime: "1768478410",
                file: "files/sample_empty.zip",
                mime_type: "application/zip",
                text: "",
            },
        ],
    };
    fs.writeFileSync(path.join(tgDir, "result.json"), JSON.stringify(resultJson, null, 2), "utf8");
    return { corruptDir, archivesDir, arabicDir, emojiDir, longDir, tgDir };
}

const OFL_SOURCES = [
    {
        file: "Amiri-Regular.ttf",
        urls: [
            "https://raw.githubusercontent.com/google/fonts/main/ofl/amiri/Amiri-Regular.ttf",
            "https://github.com/google/fonts/raw/main/ofl/amiri/Amiri-Regular.ttf",
        ],
    },
    {
        file: "Cairo-VF.ttf",
        urls: [
            "https://raw.githubusercontent.com/google/fonts/main/ofl/cairo/Cairo%5Bslnt%2Cwght%5D.ttf",
            "https://github.com/google/fonts/raw/main/ofl/cairo/Cairo%5Bslnt%2Cwght%5D.ttf",
        ],
    },
    {
        file: "Roboto-Regular.ttf",
        urls: [
            "https://raw.githubusercontent.com/google/fonts/main/ofl/roboto/Roboto%5Bwdth%2Cwght%5D.ttf",
            "https://raw.githubusercontent.com/google/fonts/main/ofl/inter/Inter%5Bopsz%2Cwght%5D.ttf",
        ],
    },
];

async function downloadFile(urls, destPath) {
    if (fs.existsSync(destPath) && fs.statSync(destPath).size > 1024) {
        return { ok: true, cached: true, bytes: fs.statSync(destPath).size };
    }
    let lastErr = null;
    for (const url of urls) {
        try {
            const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(25_000) });
            if (!res.ok) {
                lastErr = new Error(`HTTP ${res.status} for ${url}`);
                continue;
            }
            const buf = Buffer.from(await res.arrayBuffer());
            if (buf.length < 1024) {
                lastErr = new Error(`Unexpected small response (${buf.length} bytes) for ${url}`);
                continue;
            }
            fs.writeFileSync(destPath, buf);
            return { ok: true, cached: false, bytes: buf.length, url };
        } catch (err) {
            lastErr = err;
        }
    }
    return { ok: false, error: lastErr ? lastErr.message : "Download failed" };
}

async function downloadOflFixtures() {
    ensureDir(CACHE_DIR);
    const oflLocalDir = path.join(GEN_DIR, "ofl-local");
    ensureDir(oflLocalDir);

    const results = {};
    for (const item of OFL_SOURCES) {
        const cachePath = path.join(CACHE_DIR, item.file);
        const r = await downloadFile(item.urls, cachePath);
        results[item.file] = r;
        if (r.ok && item.file !== "Amiri-Regular.ttf") {
            fs.copyFileSync(cachePath, path.join(oflLocalDir, item.file));
        }
    }

    // Keep Amiri inside the mini Telegram export zip so Telegram import creates a distinct real family
    const amiriPath = path.join(CACHE_DIR, "Amiri-Regular.ttf");
    const tgDir = path.join(GEN_DIR, "mini-telegram-export");
    if (fs.existsSync(amiriPath) && fs.statSync(amiriPath).size > 1024) {
        const tgFiles = path.join(tgDir, "files");
        const tgPhotos = path.join(tgDir, "photos");
        ensureDir(tgFiles);
        ensureDir(tgPhotos);
        const zip = new AdmZip();
        zip.addLocalFile(amiriPath);
        zip.writeZip(path.join(tgFiles, "sample_arabic_font.zip"));

        const resultJson = {
            name: "QA Test Arabic Fonts Channel",
            type: "public_channel",
            id: 999000111,
            messages: [
                {
                    id: 101,
                    type: "message",
                    date: "2026-01-15T12:00:00",
                    date_unixtime: "1768478400",
                    photo: "photos/photo_1.png",
                    text: "Amiri Arabic Naskh — خط أميري تجريبي",
                },
                {
                    id: 102,
                    type: "message",
                    date: "2026-01-15T12:00:10",
                    date_unixtime: "1768478410",
                    file: "files/sample_arabic_font.zip",
                    mime_type: "application/zip",
                    text: "Amiri Regular TTF",
                },
            ],
        };
        fs.writeFileSync(path.join(tgDir, "result.json"), JSON.stringify(resultJson, null, 2), "utf8");
    }

    return { oflLocalDir, tgDir, downloads: results };
}

if (require.main === module) {
    (async () => {
        ensureDir(CACHE_DIR);
        ensureDir(GEN_DIR);
        const out = buildCorruptAndEdgeFixtures();
        if (process.argv.includes("--with-ofl")) {
            out.ofl = await downloadOflFixtures();
            const failed = Object.entries(out.ofl.downloads).filter(([, r]) => !r.ok);
            console.log("Generated QA fixtures (with OFL):", JSON.stringify(out, null, 2));
            if (failed.length > 0) process.exitCode = 1;
        } else {
            console.log("Generated QA fixtures:", JSON.stringify(out, null, 2));
        }
    })();
}

module.exports = { buildCorruptAndEdgeFixtures, downloadOflFixtures, CACHE_DIR, GEN_DIR };
