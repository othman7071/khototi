const fs = require("fs");
const path = require("path");
const { parentPort } = require("worker_threads");
const { parseFontFile, detectIconOrSymbolPack } = require("./fontParser");

function slugify(name) {
    return (
        String(name || "font")
            .toLowerCase()
            .replace(/[^a-z0-9\u0600-\u06ff]+/gi, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 48) || "font"
    );
}

function ensureDir(dirPath) {
    if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
    }
}

const SYSTEM_PATH_MARKERS = [
    path.join(process.env.WINDIR || "C:\\Windows", "Fonts").toLowerCase(),
    path.join(process.env.LOCALAPPDATA || "", "Microsoft", "Windows", "Fonts").toLowerCase(),
    path.join(process.env.APPDATA || "", "Adobe", "CoreSync", "plugins", "livetype").toLowerCase(),
    path.join(process.env.ProgramFiles || "C:\\Program Files", "Common Files", "Adobe", "Fonts").toLowerCase(),
].filter((p) => p && !p.startsWith("\\"));

function isProtectedSystemFontPath(filePath) {
    if (!filePath) return false;
    const norm = path.resolve(String(filePath)).toLowerCase();
    return SYSTEM_PATH_MARKERS.some((marker) => marker && (norm.startsWith(marker + path.sep) || norm === marker));
}

parentPort.on("message", (msg) => {
    const { batchId, tasks, fontsDir, copyFiles } = msg;
    const results = [];

    for (const task of tasks) {
        try {
            const parsed = parseFontFile(task.srcPath);
            parsed.isIconFont = detectIconOrSymbolPack({
                familyName: parsed.family,
                caption: task.caption || "",
                script: parsed.script,
                puaCount: parsed.capabilities?.puaCount || 0,
                enLetterCount: parsed.capabilities?.enLetterCount || 0,
            });

            const shouldCopy = Boolean(copyFiles && fontsDir && !isProtectedSystemFontPath(task.srcPath) && task.copyFile !== false);
            if (shouldCopy) {
                const famDir = path.join(fontsDir, slugify(parsed.family));
                ensureDir(famDir);
                const cleanFileName = path.basename(task.srcPath).replace(/[<>:"/\\|?*]/g, "_");
                const destPath = path.join(famDir, cleanFileName);
                if (!fs.existsSync(destPath)) {
                    fs.copyFileSync(task.srcPath, destPath);
                }
                parsed.installedPath = destPath;
            } else {
                parsed.installedPath = task.srcPath;
            }

            parsed.sourcePath = task.srcPath;
            parsed.sourceFileName = path.basename(task.srcPath);
            results.push({ ok: true, parsed, taskIndex: task.taskIndex });
        } catch (err) {
            results.push({ ok: false, error: err?.message || "parse error", taskIndex: task.taskIndex });
        }
    }

    parentPort.postMessage({ batchId, results });
});
