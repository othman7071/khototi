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

if (require.main === module) {
    ensureDir(CACHE_DIR);
    ensureDir(GEN_DIR);
    const out = buildCorruptAndEdgeFixtures();
    console.log("Generated QA fixtures:", JSON.stringify(out, null, 2));
}

module.exports = { buildCorruptAndEdgeFixtures, CACHE_DIR, GEN_DIR };
