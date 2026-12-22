const path = require("path");
const { app, BrowserWindow } = require("electron");

app.commandLine.appendSwitch("disable-http-cache");

app.on("window-all-closed", () => app.quit());

app.whenReady().then(() => {
    const win = new BrowserWindow({
        show: false,
        width: 960,
        height: 400,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
            backgroundThrottling: false,
        },
    });
    const workerUrl = `file://${path.join(__dirname, "worker.html").replace(/\\/g, "/")}?server=${encodeURIComponent(process.env.SPECIMEN_SERVER_URL || "")}`;
    win.loadURL(workerUrl);
    win.webContents.on("console-message", (_ev, level, msg) => {
        if (level >= 2 || /SPEC_LOG/i.test(msg)) console.error("[SPEC_WORKER]", msg);
    });
});
