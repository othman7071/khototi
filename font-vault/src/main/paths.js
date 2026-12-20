const os = require("os");
const path = require("path");
const fs = require("fs");

const TEST_PROFILE_DIR = process.env.FONT_VAULT_TEST_PROFILE
    ? path.resolve(process.env.FONT_VAULT_TEST_PROFILE)
    : "";
const IS_TEST_PROFILE = Boolean(TEST_PROFILE_DIR);

const APPDATA = IS_TEST_PROFILE
    ? path.join(TEST_PROFILE_DIR, "AppData", "Roaming")
    : process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
const LOCALAPPDATA = IS_TEST_PROFILE
    ? path.join(TEST_PROFILE_DIR, "AppData", "Local")
    : process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");

const DEFAULT_VAULT_DATA_DIR = path.join(APPDATA, "AdobeFontVault");
const PORTABLE_VAULT_DATA_DIR = IS_TEST_PROFILE
    ? path.join(TEST_PROFILE_DIR, "portable_vault_data")
    : process.resourcesPath && !process.defaultApp
        ? path.join(path.dirname(process.execPath), "vault_data")
        : path.resolve(__dirname, "../../../vault_data");
const LAUNCHER_INFO_FILE = path.join(DEFAULT_VAULT_DATA_DIR, "vault_launcher.json");
const ROOT_POINTER_FILE = path.join(DEFAULT_VAULT_DATA_DIR, "root_pointer.json");

const ADOBE_SYNC_DIR = path.join(APPDATA, "AdobeFontSync");
const MASTER_FAVORITES_FILE = path.join(ADOBE_SYNC_DIR, "master_favorites.json");
const PLUGIN_LAUNCHER_FILE = path.join(ADOBE_SYNC_DIR, "vault_launcher.json");
const ADOBE_COMMON_FONTS_DIR = IS_TEST_PROFILE
    ? path.join(TEST_PROFILE_DIR, "fake-system-fonts", "AdobeCommonFonts")
    : "C:\\Program Files\\Common Files\\Adobe\\Fonts";
const USER_WIN_FONTS_DIR = IS_TEST_PROFILE
    ? path.join(TEST_PROFILE_DIR, "fake-system-fonts", "WindowsUserFonts")
    : path.join(LOCALAPPDATA, "Microsoft", "Windows", "Fonts");
const SYSTEM_WIN_FONTS_DIR = IS_TEST_PROFILE
    ? path.join(TEST_PROFILE_DIR, "fake-system-fonts", "WindowsSystemFonts")
    : "C:\\Windows\\Fonts";
const ADOBE_CORESYNC_DIR = IS_TEST_PROFILE
    ? path.join(TEST_PROFILE_DIR, "fake-system-fonts", "AdobeCoreSync")
    : path.join(APPDATA, "Adobe", "CoreSync", "plugins", "livetype");

function ensureDir(dirPath) {
    if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
    }
}

function getRootConfig() {
    if (!fs.existsSync(ROOT_POINTER_FILE)) {
        return { mode: "appdata", customPath: "", activeDir: DEFAULT_VAULT_DATA_DIR };
    }
    try {
        const raw = JSON.parse(fs.readFileSync(ROOT_POINTER_FILE, "utf8"));
        const mode = raw.mode || "appdata";
        let activeDir = DEFAULT_VAULT_DATA_DIR;
        if (mode === "portable") activeDir = PORTABLE_VAULT_DATA_DIR;
        else if (mode === "custom" && raw.customPath) activeDir = path.resolve(raw.customPath);
        return { mode, customPath: raw.customPath || "", activeDir };
    } catch {
        return { mode: "appdata", customPath: "", activeDir: DEFAULT_VAULT_DATA_DIR };
    }
}

function setRootConfig({ mode, customPath }) {
    ensureDir(DEFAULT_VAULT_DATA_DIR);
    const cleanMode = ["appdata", "portable", "custom"].includes(mode) ? mode : "appdata";
    const payload = {
        mode: cleanMode,
        customPath: cleanMode === "custom" && customPath ? path.resolve(customPath) : "",
        updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(ROOT_POINTER_FILE, JSON.stringify(payload, null, 2), "utf8");
    return getRootConfig();
}

function getPaths() {
    const { activeDir } = getRootConfig();
    return {
        VAULT_DATA_DIR: activeDir,
        VAULT_CONFIG_FILE: path.join(activeDir, "config.json"),
        VAULT_DB_FILE: path.join(activeDir, "vault_db.json"),
        VAULT_FONTS_DIR: path.join(activeDir, "fonts"),
        VAULT_POSTERS_DIR: path.join(activeDir, "posters"),
        VAULT_WEB_THUMBS_DIR: path.join(activeDir, "web_thumbnails"),
        VAULT_DOWNLOADS_DIR: path.join(activeDir, "downloads"),
        VAULT_WATCH_STATE_FILE: path.join(activeDir, "watch_snapshots.json"),
    };
}

function ensureVaultDirectories() {
    const p = getPaths();
    ensureDir(p.VAULT_DATA_DIR);
    ensureDir(p.VAULT_FONTS_DIR);
    ensureDir(p.VAULT_POSTERS_DIR);
    ensureDir(p.VAULT_WEB_THUMBS_DIR);
    ensureDir(p.VAULT_DOWNLOADS_DIR);
    ensureDir(ADOBE_SYNC_DIR);
}

const exported = {
    TEST_PROFILE_DIR,
    IS_TEST_PROFILE,
    APPDATA,
    LOCALAPPDATA,
    DEFAULT_VAULT_DATA_DIR,
    PORTABLE_VAULT_DATA_DIR,
    ROOT_POINTER_FILE,
    ADOBE_SYNC_DIR,
    MASTER_FAVORITES_FILE,
    PLUGIN_LAUNCHER_FILE,
    ADOBE_COMMON_FONTS_DIR,
    USER_WIN_FONTS_DIR,
    SYSTEM_WIN_FONTS_DIR,
    ADOBE_CORESYNC_DIR,
    ensureDir,
    ensureVaultDirectories,
    getRootConfig,
    setRootConfig,
    getPaths,
};

for (const key of [
    "VAULT_DATA_DIR",
    "VAULT_CONFIG_FILE",
    "VAULT_DB_FILE",
    "VAULT_FONTS_DIR",
    "VAULT_POSTERS_DIR",
    "VAULT_WEB_THUMBS_DIR",
    "VAULT_DOWNLOADS_DIR",
    "VAULT_WATCH_STATE_FILE",
]) {
    Object.defineProperty(exported, key, {
        enumerable: true,
        get: () => getPaths()[key],
    });
}

module.exports = exported;
