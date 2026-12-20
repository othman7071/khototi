const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const {
    ADOBE_SYNC_DIR,
    MASTER_FAVORITES_FILE,
    ADOBE_COMMON_FONTS_DIR,
    USER_WIN_FONTS_DIR,
    TEST_PROFILE_DIR,
    IS_TEST_PROFILE,
    ensureDir,
} = require("./paths");

function runPowerShell(script) {
    return new Promise((resolve) => {
        execFile(
            "powershell.exe",
            ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
            { windowsHide: true, timeout: 15000 },
            (err, stdout, stderr) => {
                resolve({ ok: !err, stdout: (stdout || "").trim(), stderr: (stderr || "").trim() });
            }
        );
    });
}

function isAdobeCommonFontsWritable() {
    try {
        if (!fs.existsSync(ADOBE_COMMON_FONTS_DIR)) {
            fs.mkdirSync(ADOBE_COMMON_FONTS_DIR, { recursive: true });
        }
        const probe = path.join(ADOBE_COMMON_FONTS_DIR, `.vault_probe_${Date.now()}`);
        fs.writeFileSync(probe, "ok");
        fs.unlinkSync(probe);
        return true;
    } catch {
        return false;
    }
}

async function grantAdobeCommonFontsAccess() {
    if (IS_TEST_PROFILE) {
        ensureDir(ADOBE_COMMON_FONTS_DIR);
        return {
            ok: isAdobeCommonFontsWritable(),
            message: "Test profile sandbox access granted",
            sandboxed: true,
        };
    }
    const username = process.env.USERNAME || "Users";
    const psCmd = `
        $dir = "${ADOBE_COMMON_FONTS_DIR}";
        if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null };
        icacls $dir /grant "${username}:(OI)(CI)F" /T | Out-Null
    `.trim().replace(/\r?\n/g, " ");
    const escaped = psCmd.replace(/"/g, '\\"');
    const wrapper = `Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile -ExecutionPolicy Bypass -Command "${escaped}"'`;
    const res = await runPowerShell(wrapper);
    return {
        ok: isAdobeCommonFontsWritable(),
        message: res.stderr || (isAdobeCommonFontsWritable() ? "Access granted" : "Permission unchanged"),
    };
}

async function registerWindowsFontsLive(actions) {
    // actions: [{ op: 'add'|'remove', filePath, regName }]
    if (!actions || actions.length === 0) return { ok: true };
    if (IS_TEST_PROFILE) {
        try {
            const logDir = path.join(TEST_PROFILE_DIR, "fake-system-fonts");
            ensureDir(logDir);
            const entry = JSON.stringify({ at: new Date().toISOString(), actions }) + "\n";
            fs.appendFileSync(path.join(logDir, "win_font_reg_log.jsonl"), entry, "utf8");
        } catch {}
        return { ok: true, sandboxed: true, actionsCount: actions.length };
    }

    const lines = [
        'Add-Type -TypeDefinition @"',
        'using System;',
        'using System.Runtime.InteropServices;',
        'public class FontNative {',
        '    [DllImport("gdi32.dll", CharSet = CharSet.Unicode)] public static extern int AddFontResourceW(string lpszFilename);',
        '    [DllImport("gdi32.dll", CharSet = CharSet.Unicode)] public static extern bool RemoveFontResourceW(string lpFileName);',
        '    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr SendMessageTimeoutW(IntPtr hWnd, uint Msg, UIntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out UIntPtr lpdwResult);',
        '}',
        '"@',
        '$regPath = "HKCU:\\Software\\Microsoft\\Windows NT\\CurrentVersion\\Fonts"',
        'if (-not (Test-Path $regPath)) { New-Item -Path $regPath -Force | Out-Null }',
    ];

    for (const act of actions) {
        const fpEsc = String(act.filePath).replace(/"/g, '`"');
        const rnEsc = String(act.regName).replace(/"/g, '`"');
        if (act.op === "add") {
            lines.push(`[void][FontNative]::AddFontResourceW("${fpEsc}")`);
            lines.push(`Set-ItemProperty -Path $regPath -Name "${rnEsc}" -Value "${fpEsc}" -Force`);
        } else if (act.op === "remove") {
            lines.push(`[void][FontNative]::RemoveFontResourceW("${fpEsc}")`);
            lines.push(`Remove-ItemProperty -Path $regPath -Name "${rnEsc}" -ErrorAction SilentlyContinue`);
        }
    }

    lines.push('$res = [UIntPtr]::Zero');
    lines.push('[void][FontNative]::SendMessageTimeoutW([IntPtr]0xFFFF, 0x001D, [UIntPtr]::Zero, [IntPtr]::Zero, 2, 1000, [ref]$res)');

    return await runPowerShell(lines.join("\n"));
}

function readMasterFavorites() {
    ensureDir(ADOBE_SYNC_DIR);
    if (!fs.existsSync(MASTER_FAVORITES_FILE)) {
        return {
            version: "3.0.0",
            count: 0,
            favorites: [],
            detailed_favorites: [],
            updated_at: new Date().toISOString().slice(0, 19),
        };
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(MASTER_FAVORITES_FILE, "utf8"));
        if (!Array.isArray(parsed.detailed_favorites)) parsed.detailed_favorites = [];
        if (!Array.isArray(parsed.favorites)) parsed.favorites = [];
        return parsed;
    } catch {
        return {
            version: "3.0.0",
            count: 0,
            favorites: [],
            detailed_favorites: [],
            updated_at: new Date().toISOString().slice(0, 19),
        };
    }
}

function writeMasterFavorites(state) {
    ensureDir(ADOBE_SYNC_DIR);
    const sorted = [...(state.detailed_favorites || [])].sort((a, b) =>
        (a.family || "").toLowerCase().localeCompare((b.family || "").toLowerCase())
    );
    const out = {
        version: "3.0.0",
        count: sorted.length,
        favorites: sorted.map((f) => f.family),
        detailed_favorites: sorted,
        updated_at: new Date().toISOString().slice(0, 19),
    };
    const tmp = `${MASTER_FAVORITES_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2), "utf8");
    fs.renameSync(tmp, MASTER_FAVORITES_FILE);
    return out;
}

function getActivationStatusMap() {
    const master = readMasterFavorites();
    const map = {};
    for (const item of master.detailed_favorites || []) {
        const famKey = (item.family || "").toLowerCase();
        const psSet = new Set();
        if (item.postscript) psSet.add(item.postscript);
        for (const fc of item.faces || []) {
            if (fc.ps) psSet.add(fc.ps);
        }
        map[famKey] = {
            family: item.family,
            activePostscripts: Array.from(psSet),
        };
    }
    return {
        master,
        map,
        adobeCommonWritable: isAdobeCommonFontsWritable(),
    };
}

/**
 * Activates one or more faces of a font family:
 * 1. Copies .ttf/.otf into C:\Program Files\Common Files\Adobe\Fonts (if writable)
 *    AND %LOCALAPPDATA%\Microsoft\Windows\Fonts + registers live via AddFontResourceW + WM_FONTCHANGE.
 * 2. Adds/merges { family, postscript, style, script, supports_arabic, supports_latin, file_path, faces }
 *    into %APPDATA%\AdobeFontSync\master_favorites.json.
 */
async function activateFontFaces(familyDoc, facePostscripts = null) {
    const targetFaces = facePostscripts && facePostscripts.length > 0
        ? familyDoc.faces.filter((fc) => facePostscripts.includes(fc.ps))
        : familyDoc.faces;

    if (!targetFaces || targetFaces.length === 0) {
        throw new Error("No font files found for this selection.");
    }

    ensureDir(USER_WIN_FONTS_DIR);
    const commonWritable = isAdobeCommonFontsWritable();
    const winRegActions = [];
    const installedPathsByPs = {};

    for (const face of targetFaces) {
        if (!face.file_path || !fs.existsSync(face.file_path)) continue;
        const fileName = path.basename(face.file_path);

        // 1. Copy to Adobe Common Fonts if writable
        let commonDest = "";
        if (commonWritable) {
            try {
                commonDest = path.join(ADOBE_COMMON_FONTS_DIR, fileName);
                if (!fs.existsSync(commonDest)) {
                    fs.copyFileSync(face.file_path, commonDest);
                }
            } catch {
                commonDest = "";
            }
        }

        // 2. Copy to %LOCALAPPDATA%\Microsoft\Windows\Fonts & register live with Windows GDI
        const userWinDest = path.join(USER_WIN_FONTS_DIR, fileName);
        if (!fs.existsSync(userWinDest)) {
            fs.copyFileSync(face.file_path, userWinDest);
        }

        const formatSuffix = path.extname(fileName).toLowerCase() === ".otf" ? "(OpenType)" : "(TrueType)";
        const regName = `${familyDoc.family} ${face.style || "Regular"} ${formatSuffix}`.replace(/\s+/g, " ").trim();
        winRegActions.push({
            op: "add",
            filePath: userWinDest,
            regName,
        });

        installedPathsByPs[face.ps] = commonDest || userWinDest;
    }

    await registerWindowsFontsLive(winRegActions);

    // 3. Update %APPDATA%\AdobeFontSync\master_favorites.json
    const master = readMasterFavorites();
    const existingIdx = master.detailed_favorites.findIndex(
        (x) => (x.family || "").toLowerCase() === familyDoc.family.toLowerCase()
    );

    const newFaceObjs = targetFaces.map((fc) => ({
        ps: fc.ps,
        style: fc.style || "Regular",
        file_path: installedPathsByPs[fc.ps] || fc.file_path,
    }));

    if (existingIdx >= 0) {
        const existing = master.detailed_favorites[existingIdx];
        const mergedFaces = [...(existing.faces || [])];
        for (const nf of newFaceObjs) {
            const idx = mergedFaces.findIndex((ef) => ef.ps === nf.ps);
            if (idx >= 0) mergedFaces[idx] = nf;
            else mergedFaces.push(nf);
        }
        existing.faces = mergedFaces;
        if (!existing.file_path && newFaceObjs[0]) existing.file_path = newFaceObjs[0].file_path;
        master.detailed_favorites[existingIdx] = existing;
    } else {
        // Pick Regular or first face as primary
        const primary =
            newFaceObjs.find((f) => /^(regular|roman|normal|book|medium)$/i.test(f.style)) ||
            newFaceObjs[0];

        master.detailed_favorites.push({
            family: familyDoc.family,
            postscript: primary.ps,
            style: primary.style,
            script: familyDoc.script || "AR/EN",
            supports_arabic: Boolean(familyDoc.supports_arabic),
            supports_latin: Boolean(familyDoc.supports_latin),
            file_path: primary.file_path,
            faces: newFaceObjs,
        });
    }

    const saved = writeMasterFavorites(master);
    return {
        ok: true,
        master: saved,
        commonFontsCopied: commonWritable,
        activatedCount: newFaceObjs.length,
    };
}

/**
 * Deactivates a single weight or an entire family from master_favorites.json
 * and optionally cleans up installed copies from Adobe/User Fonts.
 */
async function deactivateFontFaces(familyDoc, facePostscripts = null, removeFiles = true) {
    const master = readMasterFavorites();
    const existingIdx = master.detailed_favorites.findIndex(
        (x) => (x.family || "").toLowerCase() === familyDoc.family.toLowerCase()
    );

    let facesToClean = [];
    if (existingIdx >= 0) {
        const existing = master.detailed_favorites[existingIdx];
        if (facePostscripts && facePostscripts.length > 0) {
            const removeSet = new Set(facePostscripts);
            facesToClean = (existing.faces || []).filter((f) => removeSet.has(f.ps));
            existing.faces = (existing.faces || []).filter((f) => !removeSet.has(f.ps));
            if (existing.faces.length === 0) {
                master.detailed_favorites.splice(existingIdx, 1);
            } else {
                if (removeSet.has(existing.postscript)) {
                    existing.postscript = existing.faces[0].ps;
                    existing.style = existing.faces[0].style;
                    existing.file_path = existing.faces[0].file_path;
                }
                master.detailed_favorites[existingIdx] = existing;
            }
        } else {
            facesToClean = existing.faces || [];
            master.detailed_favorites.splice(existingIdx, 1);
        }
    }

    const saved = writeMasterFavorites(master);

    if (removeFiles) {
        const targetFaces = facePostscripts && facePostscripts.length > 0
            ? familyDoc.faces.filter((fc) => facePostscripts.includes(fc.ps))
            : familyDoc.faces;

        const winActions = [];
        for (const face of targetFaces) {
            if (!face.file_path) continue;
            const fileName = path.basename(face.file_path);
            const commonFile = path.join(ADOBE_COMMON_FONTS_DIR, fileName);
            const userWinFile = path.join(USER_WIN_FONTS_DIR, fileName);

            try {
                if (fs.existsSync(commonFile)) fs.unlinkSync(commonFile);
            } catch {}

            if (fs.existsSync(userWinFile)) {
                const formatSuffix = path.extname(fileName).toLowerCase() === ".otf" ? "(OpenType)" : "(TrueType)";
                const regName = `${familyDoc.family} ${face.style || "Regular"} ${formatSuffix}`.replace(/\s+/g, " ").trim();
                winActions.push({ op: "remove", filePath: userWinFile, regName });
            }
        }
        if (winActions.length > 0) {
            await registerWindowsFontsLive(winActions);
            for (const act of winActions) {
                try {
                    if (fs.existsSync(act.filePath)) fs.unlinkSync(act.filePath);
                } catch {}
            }
        }
    }

    return {
        ok: true,
        master: saved,
        removedCount: facesToClean.length,
    };
}

function watchMasterFavorites(onChange) {
    ensureDir(ADOBE_SYNC_DIR);
    let timer = null;
    try {
        return fs.watch(ADOBE_SYNC_DIR, (event, filename) => {
            if (!filename || filename.includes("master_favorites.json")) {
                if (timer) clearTimeout(timer);
                timer = setTimeout(() => {
                    onChange(getActivationStatusMap());
                }, 150);
            }
        });
    } catch {
        return null;
    }
}

module.exports = {
    isAdobeCommonFontsWritable,
    grantAdobeCommonFontsAccess,
    readMasterFavorites,
    getActivationStatusMap,
    activateFontFaces,
    deactivateFontFaces,
    watchMasterFavorites,
};
