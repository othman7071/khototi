const path = require("path");
const { app, BrowserWindow } = require("electron");

app.commandLine.appendSwitch("disable-http-cache");

app.on("window-all-closed", () => app.quit());

app.whenReady().then(() => {
    const win = new BrowserWindow({
        show: false,
        width: 800,
        height: 400,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
            backgroundThrottling: false,
        },
    });
    const matcherPath = path.resolve(__dirname, "../../../font-vault/src/shared/visualDescriptor.js");
    const workerUrl = `file://${path.join(__dirname, "worker.html").replace(/\\/g, "/")}?server=${encodeURIComponent(process.env.EMBED_SERVER_URL || "")}&matcher=${encodeURIComponent(matcherPath)}`;
    win.loadURL(workerUrl);
    win.webContents.on("console-message", (_ev, level, msg) => {
        if (level >= 2 || /EMBED_LOG/i.test(msg)) console.error("[WORKER]", msg);
    });
});
