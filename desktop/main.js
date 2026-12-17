// Kestrel Desk for Windows: a window onto the hosted Kestrel site (screens update with every deploy),
// plus "Update available → Install" for the app itself from GitHub Releases.
const { app, BrowserWindow, shell, dialog } = require("electron");
const { autoUpdater } = require("electron-updater");

const URL = process.env.KESTREL_URL || "https://kestrel-helpdesk.vercel.app";
const DMG = "https://github.com/mis1navingroup/Kestrel/releases/latest/download/Kestrel-Desk.dmg";

if (!app.requestSingleInstanceLock()) app.quit();
app.setAppUserModelId("com.navingroup.kestreldesk"); // Windows desktop notifications need this

let win;
function open() {
  win = new BrowserWindow({
    width: 1400, height: 900, minWidth: 900, minHeight: 600,
    title: "Kestrel Desk", icon: __dirname + "/build/icon.ico", autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  // The site hides its "Download app" icon when it sees this.
  win.webContents.setUserAgent(`${win.webContents.getUserAgent()} KestrelDesk/${app.getVersion()}`);
  // Links to other sites open in the normal browser, not inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(URL)) { shell.openExternal(url); return { action: "deny" }; }
    return { action: "allow" };
  });
  win.loadURL(URL);
}

app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(() => {
  open();
  if (!app.isPackaged) return;
  autoUpdater.autoDownload = false;
  autoUpdater.on("update-available", async (info) => {
    const { response } = await dialog.showMessageBox(win, {
      type: "info", buttons: ["Install update", "Later"], defaultId: 0, cancelId: 1,
      title: "Update available", message: `Kestrel Desk ${info.version} is available.`, detail: process.platform === "darwin" ? "The new installer downloads; open it and drag Kestrel Desk into Applications." : "It downloads in the background, then the app restarts to finish.",
    });
    if (response !== 0) return;
    // Mac: one-click install needs a paid Apple signature, so download the new .dmg instead.
    if (process.platform === "darwin") shell.openExternal(DMG);
    else autoUpdater.downloadUpdate();
  });
  autoUpdater.on("update-downloaded", () => autoUpdater.quitAndInstall());
  autoUpdater.on("error", (e) => console.error("update check failed:", e?.message ?? e));
  autoUpdater.checkForUpdates().catch(() => {});
  setInterval(() => autoUpdater.checkForUpdates().catch(() => {}), 6 * 60 * 60 * 1000);
});
app.on("window-all-closed", () => app.quit());
