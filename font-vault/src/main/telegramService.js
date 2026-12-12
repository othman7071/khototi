const fs = require("fs");
const net = require("net");
const path = require("path");
const { TelegramClient, Api } = require("telegram");
const { StringSession } = require("telegram/sessions");
const { NewMessage } = require("telegram/events");
const paths = require("./paths");
const { loadConfig, saveConfig, loadVaultDb, ingestFontSourceFile } = require("./vaultStore");

const SUPPORTED_FONT_EXTS = new Set([".zip", ".rar", ".7z", ".ttf", ".otf"]);

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function getDocumentFilename(msg) {
    const doc = msg?.media?.document;
    if (!doc) return "";
    for (const attr of doc.attributes || []) {
        if (attr.fileName) return String(attr.fileName);
    }
    const mime = (doc.mimeType || "").toLowerCase();
    if (mime.includes("zip")) return `font_${msg.id}.zip`;
    if (mime.includes("rar")) return `font_${msg.id}.rar`;
    if (mime.includes("font-sfnt") || mime.includes("ttf")) return `font_${msg.id}.ttf`;
    if (mime.includes("otf")) return `font_${msg.id}.otf`;
    return "";
}

function isFontMessage(msg) {
    const fname = getDocumentFilename(msg);
    if (!fname) return false;
    return SUPPORTED_FONT_EXTS.has(path.extname(fname).toLowerCase());
}

function hasPhotoMedia(msg) {
    if (!msg || !msg.media) return false;
    if (msg.media.className === "MessageMediaPhoto" || msg.media.photo) return true;
    const mime = msg.media.document?.mimeType || "";
    return mime.startsWith("image/");
}

function normalizeChannelInput(raw) {
    let val = String(raw || "").trim();
    if (!val) return "";
    val = val.replace(/^https?:\/\/(t\.me|telegram\.me)\//i, "");
    val = val.replace(/\/+$/, "");
    if (val.startsWith("joinchat/")) {
        return "+" + val.slice("joinchat/".length);
    }
    if (!val.startsWith("@") && !val.startsWith("+") && !/^-?\d+$/.test(val)) {
        val = "@" + val;
    }
    return val;
}

function parseProxyLink(rawInput) {
    const raw = String(rawInput || "").trim();
    if (!raw) return null;

    // 1. t.me/proxy?server=...&port=...&secret=... or tg://proxy?... or tg://socks?...
    if (/^(https?:\/\/)?(t\.me|telegram\.me)\/(proxy|socks)/i.test(raw) || /^tg:\/\/(proxy|socks)/i.test(raw)) {
        const normalizedUrl = raw
            .replace(/^tg:\/\//i, "https://t.me/")
            .replace(/^(?!https?:\/\/)/i, "https://");
        const u = new URL(normalizedUrl);
        const server = (u.searchParams.get("server") || "").trim();
        const port = (u.searchParams.get("port") || "").trim();
        const secret = (u.searchParams.get("secret") || "").trim();
        const user = (u.searchParams.get("user") || u.searchParams.get("username") || "").trim();
        const pass = (u.searchParams.get("pass") || u.searchParams.get("password") || "").trim();
        if (!server || !port) return null;
        if (secret || u.pathname.toLowerCase().includes("proxy")) {
            return { enabled: true, mode: "mtproxy", host: server, port, secret, username: "", password: "", rawLink: raw };
        }
        return { enabled: true, mode: "socks5", host: server, port, username: user, password: pass, secret: "", rawLink: raw };
    }

    // 2. socks5://user:pass@host:port or socks5://host:port
    if (/^socks5?:\/\//i.test(raw)) {
        const u = new URL(raw);
        return {
            enabled: true,
            mode: "socks5",
            host: u.hostname,
            port: String(u.port || "1080"),
            username: decodeURIComponent(u.username || ""),
            password: decodeURIComponent(u.password || ""),
            secret: "",
            rawLink: raw,
        };
    }

    // 3. host:port
    const hp = raw.match(/^([^:\s]+):(\d{2,5})$/);
    if (hp) {
        return {
            enabled: true,
            mode: "socks5",
            host: hp[1],
            port: hp[2],
            username: "",
            password: "",
            secret: "",
            rawLink: raw,
        };
    }
    return null;
}

function buildGramJsProxy(proxyCfg) {
    if (!proxyCfg || !proxyCfg.enabled || !proxyCfg.host || !proxyCfg.port) return undefined;
    const portNum = Number(proxyCfg.port);
    if (!portNum) return undefined;
    if (proxyCfg.mode === "mtproxy" && proxyCfg.secret) {
        return {
            ip: String(proxyCfg.host).trim(),
            port: portNum,
            secret: String(proxyCfg.secret).trim(),
            MTProxy: true,
            timeout: 12,
        };
    }
    return {
        ip: String(proxyCfg.host).trim(),
        port: portNum,
        socksType: 5,
        username: proxyCfg.username || undefined,
        password: proxyCfg.password || undefined,
        timeout: 12,
    };
}

function tcpProbe(host, port, timeoutMs = 2500) {
    return new Promise((resolve) => {
        const t0 = Date.now();
        const sock = net.createConnection({ host, port: Number(port) });
        let done = false;
        const finish = (ok) => {
            if (done) return;
            done = true;
            sock.destroy();
            resolve(ok ? Date.now() - t0 : null);
        };
        sock.setTimeout(timeoutMs);
        sock.on("connect", () => finish(true));
        sock.on("timeout", () => finish(false));
        sock.on("error", () => finish(false));
    });
}

async function fetchSoliSpiritProxies() {
    const urls = [
        "https://raw.githubusercontent.com/SoliSpirit/mtproto/master/verified.txt",
        "https://raw.githubusercontent.com/SoliSpirit/mtproto/master/all_proxies.txt",
    ];

    let rawText = "";
    for (const url of urls) {
        try {
            const resp = await fetch(url, { signal: AbortSignal.timeout(8000) });
            if (resp.ok) {
                rawText = await resp.text();
                if (rawText.trim()) break;
            }
        } catch {}
    }
    if (!rawText.trim()) {
        throw new Error("Could not fetch SoliSpirit/mtproto proxy list from GitHub.");
    }

    const candidates = [];
    const seen = new Set();
    for (const line of rawText.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const parsed = parseProxyLink(trimmed);
        if (!parsed || parsed.mode !== "mtproxy") continue;
        // GramJS TCPMTProxy supports 16-byte (32 hex) or 17-byte dd+32 hex secrets
        if (!/^(dd)?[a-f0-9]{32}$/i.test(parsed.secret)) continue;
        const key = `${parsed.host}:${parsed.port}:${parsed.secret}`;
        if (seen.has(key)) continue;
        seen.add(key);
        candidates.push(parsed);
    }

    if (candidates.length === 0) {
        throw new Error("No GramJS-compatible MTProto proxies found in SoliSpirit list.");
    }

    // Probe up to 28 candidates in parallel to find the fastest live proxies
    const batch = candidates.slice(0, 28);
    const probed = await Promise.all(
        batch.map(async (p) => ({
            ...p,
            latencyMs: await tcpProbe(p.host, p.port, 2500),
        }))
    );

    const alive = probed
        .filter((p) => p.latencyMs !== null)
        .sort((a, b) => a.latencyMs - b.latencyMs);

    if (alive.length === 0) {
        throw new Error("Fetched SoliSpirit list, but none of the tested proxies responded within 2.5s.");
    }

    return alive;
}

class TelegramService {
    constructor(emitEvent) {
        this.emit = emitEvent || (() => {});
        this.client = null;
        this.channelEntity = null;
        this.channelEntities = new Map(); // chanId -> { entity, title, input, buffer: [] }
        this.newMessageHandler = null;
        this.pendingAuth = null; // { resolveCode, rejectCode, resolvePass, rejectPass }
        this.isSyncing = false;
        this.cancelSyncFlag = false;
        this.recentChannelBuffer = [];
        this.status = {
            connected: false,
            authorized: false,
            user: null,
            channelTitle: "",
            channelId: "",
            channelInput: "",
            listening: false,
            syncing: false,
        };
    }

    getStatus() {
        const cfg = loadConfig();
        return {
            ...this.status,
            hasCredentials: Boolean(cfg.apiId && cfg.apiHash),
            hasSession: Boolean(cfg.session),
            channelTitle: this.status.channelTitle || cfg.channelTitle || "",
            channelInput: this.status.channelInput || cfg.channelInput || "",
            channelId: this.status.channelId || cfg.channelId || "",
            channels: cfg.telegramChannels || [],
        };
    }

    async initFromSavedSession() {
        const cfg = loadConfig();
        if (!cfg.apiId || !cfg.apiHash || !cfg.session) {
            return this.getStatus();
        }
        try {
            await this._createClient(cfg.apiId, cfg.apiHash, cfg.session);
            await this.client.connect();
            const auth = await this.client.isUserAuthorized();
            this.status.connected = true;
            this.status.authorized = Boolean(auth);

            if (auth) {
                const me = await this.client.getMe();
                this.status.user = {
                    id: String(me.id),
                    firstName: me.firstName || "",
                    username: me.username || "",
                    phone: me.phone || cfg.phone || "",
                };
                const list = (cfg.telegramChannels || []).filter((c) => c.enabled !== false && (c.input || c.id));
                if (list.length > 0) {
                    for (const ch of list) {
                        try {
                            await this.connectChannel(ch.input || ch.id);
                        } catch {}
                    }
                } else if (cfg.channelInput) {
                    await this.connectChannel(cfg.channelInput);
                }
            }
        } catch (err) {
            this.emit("telegram-error", { message: `Auto-connect failed: ${err.message}` });
        }
        this.emit("telegram-status", this.getStatus());
        return this.getStatus();
    }

    async _createClient(apiId, apiHash, sessionString = "", proxyOverride = null) {
        if (this.client) {
            try {
                await this.client.disconnect();
            } catch {}
        }
        const cfg = loadConfig();
        const proxyCfg = proxyOverride || cfg.proxy;
        const gramProxy = buildGramJsProxy(proxyCfg);

        const session = new StringSession(sessionString || "");
        const clientOpts = {
            connectionRetries: 5,
            useWSS: false,
        };
        if (gramProxy) {
            clientOpts.proxy = gramProxy;
        }
        this.client = new TelegramClient(session, Number(apiId), String(apiHash).trim(), clientOpts);
        this.client.setLogLevel("none");
        return this.client;
    }

    async saveProxySettings(proxySettings) {
        const current = loadConfig();
        const mergedProxy = { ...(current.proxy || {}), ...(proxySettings || {}) };
        saveConfig({ proxy: mergedProxy });
        if (current.apiId && current.apiHash && current.session) {
            await this.initFromSavedSession();
        }
        return { ok: true, proxy: mergedProxy };
    }

    async startLogin({ apiId, apiHash, phone }) {
        const cleanId = Number(String(apiId).trim());
        const cleanHash = String(apiHash).trim();
        const cleanPhone = String(phone).trim();
        if (!cleanId || !cleanHash || !cleanPhone) {
            throw new Error("Please enter API ID, API Hash, and Phone Number.");
        }

        saveConfig({ apiId: String(cleanId), apiHash: cleanHash, phone: cleanPhone });
        await this._createClient(cleanId, cleanHash, "");

        this.pendingAuth = {};

        return new Promise((resolve, reject) => {
            this.client
                .start({
                    phoneNumber: async () => cleanPhone,
                    phoneCode: () =>
                        new Promise((resCode, rejCode) => {
                            this.pendingAuth.resolveCode = resCode;
                            this.pendingAuth.rejectCode = rejCode;
                            this.emit("auth-step", { step: "code", phone: cleanPhone });
                        }),
                    password: (hint) =>
                        new Promise((resPass, rejPass) => {
                            this.pendingAuth.resolvePass = resPass;
                            this.pendingAuth.rejectPass = rejPass;
                            this.emit("auth-step", { step: "password", hint: hint || "" });
                        }),
                    onError: (err) => {
                        this.emit("auth-step", { step: "error", message: err.message || String(err) });
                    },
                })
                .then(async () => {
                    const savedSession = this.client.session.save();
                    const me = await this.client.getMe();
                    saveConfig({
                        apiId: String(cleanId),
                        apiHash: cleanHash,
                        phone: cleanPhone,
                        session: savedSession,
                    });
                    this.status.connected = true;
                    this.status.authorized = true;
                    this.status.user = {
                        id: String(me.id),
                        firstName: me.firstName || "",
                        username: me.username || "",
                        phone: me.phone || cleanPhone,
                    };
                    this.pendingAuth = null;
                    this.emit("auth-step", { step: "authorized", user: this.status.user });
                    this.emit("telegram-status", this.getStatus());
                    resolve({ ok: true, status: this.getStatus() });
                })
                .catch((err) => {
                    this.pendingAuth = null;
                    this.emit("auth-step", { step: "error", message: err.message || String(err) });
                    reject(err);
                });
        });
    }

    submitLoginCode(code) {
        if (!this.pendingAuth || !this.pendingAuth.resolveCode) {
            throw new Error("No pending verification code prompt.");
        }
        const fn = this.pendingAuth.resolveCode;
        this.pendingAuth.resolveCode = null;
        fn(String(code || "").trim());
        return { ok: true };
    }

    submitLoginPassword(password) {
        if (!this.pendingAuth || !this.pendingAuth.resolvePass) {
            throw new Error("No pending 2FA password prompt.");
        }
        const fn = this.pendingAuth.resolvePass;
        this.pendingAuth.resolvePass = null;
        fn(String(password || ""));
        return { ok: true };
    }

    async logout() {
        if (this.client) {
            try {
                await this.client.logOut();
            } catch {}
            try {
                await this.client.disconnect();
            } catch {}
        }
        this.client = null;
        this.channelEntity = null;
        this.channelEntities.clear();
        this.status = {
            connected: false,
            authorized: false,
            user: null,
            channelTitle: "",
            channelId: "",
            channelInput: "",
            listening: false,
            syncing: false,
        };
        saveConfig({ session: "", channelInput: "", channelTitle: "", channelId: "", telegramChannels: [] });
        this.emit("telegram-status", this.getStatus());
        return { ok: true };
    }

    removeChannel(channelId) {
        const targetId = String(channelId || "").replace(/^-100/, "");
        this.channelEntities.delete(targetId);
        const cfg = loadConfig();
        const remaining = (cfg.telegramChannels || []).filter(
            (c) => String(c.id || "").replace(/^-100/, "") !== targetId && c.input !== channelId
        );
        const first = remaining[0] || null;
        saveConfig({
            telegramChannels: remaining,
            channelInput: first ? first.input : "",
            channelTitle: first ? first.title : "",
            channelId: first ? first.id : "",
        });
        this.status.channelTitle = first ? first.title : "";
        this.status.channelId = first ? first.id : "";
        this.status.channelInput = first ? first.input : "";
        this.channelEntity = first && this.channelEntities.get(String(first.id))?.entity || null;
        this._attachRealtimeListener();
        this.emit("telegram-status", this.getStatus());
        return { ok: true, channels: remaining, status: this.getStatus() };
    }

    async listJoinedChannels() {
        if (!this.client || !this.status.authorized) {
            throw new Error("Connect your Telegram account first.");
        }
        const dialogs = await this.client.getDialogs({ limit: 100 });
        const channels = [];
        for (const d of dialogs) {
            if (d.isChannel || d.isGroup) {
                const ent = d.entity;
                channels.push({
                    id: String(ent.id),
                    title: d.title || ent.title || "Unnamed Channel",
                    username: ent.username ? `@${ent.username}` : "",
                    isBroadcast: Boolean(ent.broadcast),
                });
            }
        }
        return channels;
    }

    async connectChannel(rawChannelInput) {
        if (!this.client || !this.status.authorized) {
            throw new Error("Please log in to Telegram first.");
        }
        const normalized = normalizeChannelInput(rawChannelInput);
        if (!normalized) {
            throw new Error("Enter a Telegram channel username or invite link.");
        }

        let entity = null;
        if (normalized.startsWith("+")) {
            const hash = normalized.slice(1);
            try {
                const check = await this.client.invoke(new Api.messages.CheckChatInvite({ hash }));
                if (check.chat) {
                    entity = check.chat;
                } else {
                    const res = await this.client.invoke(new Api.messages.ImportChatInvite({ hash }));
                    entity = res.chats?.[0];
                }
            } catch (e) {
                // If already a participant, try resolving dialogs
                const dialogs = await this.client.getDialogs({ limit: 100 });
                const found = dialogs.find((d) => d.title && normalized.includes(d.title));
                if (found) entity = found.entity;
                else throw e;
            }
        } else if (/^-?\d+$/.test(normalized)) {
            const targetId = normalized.replace(/^-100/, "");
            const dialogs = await this.client.getDialogs({ limit: 120 });
            const match = dialogs.find((d) => String(d.entity?.id) === targetId || String(d.id) === normalized);
            entity = match ? match.entity : await this.client.getEntity(Number(normalized));
        } else {
            entity = await this.client.getEntity(normalized);
        }

        if (!entity) {
            throw new Error("Could not resolve Telegram channel.");
        }

        this.channelEntity = entity;
        const title = entity.title || entity.username || normalized;
        const chanId = String(entity.id).replace(/^-100/, "");
        const chanInput = entity.username ? `@${entity.username}` : normalized;

        this.channelEntities.set(chanId, {
            entity,
            title,
            input: chanInput,
            buffer: this.channelEntities.get(chanId)?.buffer || [],
        });

        const cfg = loadConfig();
        const existingChannels = [...(cfg.telegramChannels || [])];
        const chIdx = existingChannels.findIndex(
            (c) => String(c.id || "").replace(/^-100/, "") === chanId || c.input === chanInput
        );
        const rec = {
            id: chanId,
            input: chanInput,
            title,
            lastSyncedMsgId: chIdx >= 0 ? existingChannels[chIdx].lastSyncedMsgId || 0 : 0,
            enabled: true,
            addedAt: chIdx >= 0 ? existingChannels[chIdx].addedAt : new Date().toISOString(),
        };
        if (chIdx >= 0) existingChannels[chIdx] = rec;
        else existingChannels.push(rec);

        saveConfig({
            channelInput: chanInput,
            channelTitle: title,
            channelId: chanId,
            telegramChannels: existingChannels,
        });

        this.status.channelTitle = title;
        this.status.channelId = chanId;
        this.status.channelInput = chanInput;

        this._attachRealtimeListener();
        this.emit("telegram-status", this.getStatus());

        return {
            ok: true,
            channelTitle: title,
            channelId: chanId,
            channelInput: chanInput,
            channels: existingChannels,
        };
    }

    _attachRealtimeListener() {
        if (!this.client) return;
        if (this.newMessageHandler) {
            try {
                this.client.removeEventHandler(this.newMessageHandler, new NewMessage({}));
            } catch {}
            this.newMessageHandler = null;
        }
        if (this.channelEntities.size === 0) {
            this.status.listening = false;
            return;
        }

        this.newMessageHandler = async (event) => {
            try {
                const msg = event.message;
                if (!msg) return;
                const peerId = String(
                    msg.peerId?.channelId ||
                    msg.peerId?.chatId ||
                    msg.chatId ||
                    ""
                ).replace(/^-100/, "");

                const chInfo = this.channelEntities.get(peerId);
                if (!chInfo) return;

                chInfo.buffer.push(msg);
                if (chInfo.buffer.length > 20) {
                    chInfo.buffer.shift();
                }

                if (isFontMessage(msg)) {
                    await sleep(1200);
                    const result = await this._processFontMessage(msg, chInfo.buffer, chInfo.title);
                    if (result && result.families.length > 0) {
                        const cfgNow = loadConfig();
                        const updatedChans = (cfgNow.telegramChannels || []).map((c) =>
                            String(c.id || "").replace(/^-100/, "") === peerId
                                ? { ...c, lastSyncedMsgId: Math.max(c.lastSyncedMsgId || 0, msg.id) }
                                : c
                        );
                        saveConfig({
                            lastSyncedMsgId: Math.max(cfgNow.lastSyncedMsgId || 0, msg.id),
                            telegramChannels: updatedChans,
                        });
                        this.emit("new-font-added", {
                            families: result.families,
                            parsedCount: result.parsedCount,
                            messageId: msg.id,
                            channelTitle: chInfo.title,
                        });
                    }
                }
            } catch (err) {
                this.emit("telegram-error", { message: `Live watcher error: ${err.message}` });
            }
        };

        this.client.addEventHandler(this.newMessageHandler, new NewMessage({}));
        this.status.listening = true;
    }

    async _downloadPostersFromMessages(candidateMessages, msgId) {
        paths.ensureVaultDirectories();
        const outPaths = [];
        let idx = 0;

        for (const m of candidateMessages) {
            if (!hasPhotoMedia(m)) continue;
            const outPath = path.join(paths.VAULT_POSTERS_DIR, `tg_${msgId}_${idx}.jpg`);
            idx++;
            if (fs.existsSync(outPath) && fs.statSync(outPath).size > 200) {
                outPaths.push(outPath);
                continue;
            }
            try {
                const buffer = await this.client.downloadMedia(m, { workers: 1 });
                if (buffer && buffer.length > 200) {
                    fs.writeFileSync(outPath, buffer);
                    outPaths.push(outPath);
                }
            } catch {}
        }
        return outPaths;
    }

    _pairContextMessages(fontMsg, contextPool) {
        const groupedId = fontMsg.groupedId ? String(fontMsg.groupedId) : null;
        const msgTime = fontMsg.date || 0;

        // 1. Same Telegram album (groupedId)
        let peers = [];
        if (groupedId) {
            peers = contextPool.filter((m) => m.groupedId && String(m.groupedId) === groupedId);
        }

        // 2. Adjacent messages within +-2 IDs and 120s
        if (peers.length <= 1) {
            peers = contextPool.filter((m) => {
                const idDiff = Math.abs((m.id || 0) - fontMsg.id);
                const timeDiff = Math.abs((m.date || 0) - msgTime);
                return idDiff <= 2 && timeDiff <= 120;
            });
        }

        // Sort so fontMsg itself is checked first for caption, then neighbors closest in ID
        peers.sort((a, b) => Math.abs(a.id - fontMsg.id) - Math.abs(b.id - fontMsg.id));

        let caption = (fontMsg.message || "").trim();
        if (!caption) {
            for (const p of peers) {
                const txt = (p.message || "").trim();
                if (txt) {
                    caption = txt;
                    break;
                }
            }
        }

        return { caption, contextMessages: [fontMsg, ...peers] };
    }

    async _processFontMessage(fontMsg, contextPool, channelTitle = "") {
        paths.ensureVaultDirectories();
        const db = loadVaultDb();
        const resolvedTitle = channelTitle || this.status.channelTitle || loadConfig().channelTitle || "";
        const peerKey = `${resolvedTitle}:${fontMsg.id}`;
        if (db.processedMessageIds.includes(peerKey) || db.processedMessageIds.includes(fontMsg.id)) {
            return { skipped: true, families: [], parsedCount: 0 };
        }

        const rawName = getDocumentFilename(fontMsg).replace(/[<>:"/\\|?*]/g, "_");
        const downloadPath = path.join(paths.VAULT_DOWNLOADS_DIR, `msg_${fontMsg.id}_${rawName}`);

        try {
            const fileBuffer = await this.client.downloadMedia(fontMsg, { workers: 1 });
            if (!fileBuffer || fileBuffer.length === 0) {
                return { families: [], parsedCount: 0 };
            }
            fs.writeFileSync(downloadPath, fileBuffer);

            const { caption, contextMessages } = this._pairContextMessages(fontMsg, contextPool);
            const thumbnails = await this._downloadPostersFromMessages(contextMessages, fontMsg.id);

            const res = await ingestFontSourceFile(downloadPath, {
                caption,
                posterPath: thumbnails[0] || "",
                thumbnails,
                channel: resolvedTitle,
                messageId: peerKey,
                messageDate: fontMsg.date ? new Date(fontMsg.date * 1000).toISOString() : new Date().toISOString(),
                source: "telegram",
            });

            return res;
        } finally {
            try {
                if (fs.existsSync(downloadPath)) fs.unlinkSync(downloadPath);
            } catch {}
        }
    }

    cancelSync() {
        this.cancelSyncFlag = true;
        return { ok: true };
    }

    async syncHistory({ maxMessages = 300, channelId = "" } = {}) {
        if (!this.client || !this.status.authorized || (this.channelEntities.size === 0 && !this.channelEntity)) {
            throw new Error("Connect your Telegram account and add at least one channel first.");
        }
        if (this.isSyncing) {
            return { ok: false, error: "Sync already in progress." };
        }

        const targets = [];
        if (channelId) {
            const cleanId = String(channelId).replace(/^-100/, "");
            const ch = this.channelEntities.get(cleanId);
            if (ch) targets.push({ id: cleanId, ...ch });
        } else {
            for (const [id, ch] of this.channelEntities.entries()) {
                targets.push({ id, ...ch });
            }
        }
        if (targets.length === 0 && this.channelEntity) {
            targets.push({
                id: String(this.channelEntity.id),
                entity: this.channelEntity,
                title: this.status.channelTitle || "Channel",
            });
        }

        this.isSyncing = true;
        this.cancelSyncFlag = false;
        this.status.syncing = true;
        this.emit("telegram-status", this.getStatus());

        let fetchedMessages = 0;
        let downloadedArchives = 0;
        let addedFamilies = 0;
        let totalFontPosts = 0;
        let processedPosts = 0;
        let maxMsgIdSeen = loadConfig().lastSyncedMsgId || 0;
        const db = loadVaultDb();
        const alreadyProcessed = new Set(db.processedMessageIds || []);

        try {
            const batchSize = 50;
            for (const target of targets) {
                if (this.cancelSyncFlag) break;
                let offsetId = 0;
                let chFetched = 0;
                const allCollected = [];

                this.emit("sync-progress", {
                    phase: "scanning",
                    fetchedMessages,
                    totalFontPosts,
                    processedPosts,
                    addedFamilies,
                    message: `Scanning ${target.title}...`,
                });

                while (chFetched < maxMessages && !this.cancelSyncFlag) {
                    let batch;
                    try {
                        batch = await this.client.getMessages(target.entity, {
                            limit: Math.min(batchSize, maxMessages - chFetched),
                            offsetId,
                        });
                    } catch (err) {
                        if (err.seconds) {
                            this.emit("sync-progress", {
                                phase: "rate-limit",
                                fetchedMessages,
                                message: `Telegram rate limit — waiting ${err.seconds}s...`,
                            });
                            await sleep((err.seconds + 1) * 1000);
                            continue;
                        }
                        throw err;
                    }

                    if (!batch || batch.length === 0) break;
                    allCollected.push(...batch);
                    chFetched += batch.length;
                    fetchedMessages += batch.length;
                    offsetId = batch[batch.length - 1].id;

                    this.emit("sync-progress", {
                        phase: "scanning",
                        fetchedMessages,
                        totalFontPosts: totalFontPosts + allCollected.filter(isFontMessage).length,
                        processedPosts,
                        addedFamilies,
                        message: `Scanned ${fetchedMessages} posts (${target.title})...`,
                    });

                    if (batch.length < batchSize) break;
                    await sleep(350);
                }

                const fontMessages = allCollected.filter(isFontMessage).reverse();
                totalFontPosts += fontMessages.length;

                for (const fMsg of fontMessages) {
                    if (this.cancelSyncFlag) break;
                    if (fMsg.id > maxMsgIdSeen) maxMsgIdSeen = fMsg.id;

                    const peerKey = `${target.title}:${fMsg.id}`;
                    if (alreadyProcessed.has(peerKey) || alreadyProcessed.has(fMsg.id)) {
                        processedPosts++;
                        continue;
                    }

                    this.emit("sync-progress", {
                        phase: "downloading",
                        fetchedMessages,
                        totalFontPosts,
                        processedPosts,
                        addedFamilies,
                        message: `[${target.title}] Downloading ${getDocumentFilename(fMsg)}...`,
                    });

                    try {
                        const res = await this._processFontMessage(fMsg, allCollected, target.title);
                        if (!res.skipped) {
                            downloadedArchives++;
                            addedFamilies += res.families.length;
                            if (res.families.length > 0) {
                                this.emit("vault-updated-batch", { families: res.families });
                            }
                        }
                    } catch (err) {
                        if (err.seconds) {
                            await sleep((err.seconds + 1) * 1000);
                        }
                    }

                    processedPosts++;
                    this.emit("sync-progress", {
                        phase: "downloading",
                        fetchedMessages,
                        totalFontPosts,
                        processedPosts,
                        addedFamilies,
                        message: `Processed ${processedPosts}/${totalFontPosts} font posts (${addedFamilies} families)`,
                    });

                    await sleep(250);
                }
            }

            if (maxMsgIdSeen > 0) {
                saveConfig({ lastSyncedMsgId: maxMsgIdSeen });
            }

            const finalSummary = {
                ok: true,
                cancelled: this.cancelSyncFlag,
                fetchedMessages,
                totalFontPosts,
                downloadedArchives,
                addedFamilies,
            };

            this.emit("sync-progress", {
                phase: "complete",
                fetchedMessages,
                totalFontPosts,
                processedPosts: totalFontPosts,
                addedFamilies,
                message: this.cancelSyncFlag
                    ? `Sync paused (${addedFamilies} new families added)`
                    : `Sync complete — ${addedFamilies} new font families indexed`,
            });

            return finalSummary;
        } finally {
            this.isSyncing = false;
            this.status.syncing = false;
            this.emit("telegram-status", this.getStatus());
        }
    }
}

module.exports = {
    TelegramService,
    parseProxyLink,
    fetchSoliSpiritProxies,
};
