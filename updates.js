// Automatic updates for the installed app. Does nothing until a release address is built in.
const fs = require("node:fs");
const path = require("node:path");
const { app } = require("electron");

function setupUpdates({ enabled, busy, send }) {
  let state = { status: "none", version: null };
  const set = (s) => { state = { ...state, ...s }; send({ type: "update", data: state }); };
  const configured = app.isPackaged && !process.env.PORTABLE_EXECUTABLE_DIR && fs.existsSync(path.join(process.resourcesPath, "app-update.yml"));
  if (!configured) { state.status = process.env.PORTABLE_EXECUTABLE_DIR ? "portable" : "unconfigured"; return { state: () => ({ ...state, current: app.getVersion() }), check: async () => state, install() {} }; }
  const { autoUpdater } = require("electron-updater");
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = null;
  autoUpdater.on("update-available", (i) => set({ status: "downloading", version: i.version }));
  autoUpdater.on("update-not-available", () => set({ status: "latest" }));
  autoUpdater.on("download-progress", (p) => set({ status: "downloading", percent: Math.round(p.percent) }));
  autoUpdater.on("update-downloaded", (i) => set({ status: "ready", version: i.version }));
  autoUpdater.on("error", (e) => set({ status: "error", error: String(e.message).split("\n")[0].slice(0, 200) }));
  const check = async () => { if (state.status === "ready") return state; await autoUpdater.checkForUpdates().catch(() => {}); return state; };
  const auto = () => { if (enabled() && !busy()) check(); };
  setTimeout(auto, 8000); setInterval(auto, 6 * 3600e3).unref();
  return { state: () => ({ ...state, current: app.getVersion() }), check, install: () => autoUpdater.quitAndInstall(true, true) };
}
module.exports = { setupUpdates };
