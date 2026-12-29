const { contextBridge, ipcRenderer, webUtils } = require("electron");
contextBridge.exposeInMainWorld("api", {
  call: (name, ...args) => ipcRenderer.invoke("api", name, args),
  on: (cb) => ipcRenderer.on("event", (_e, d) => cb(d)),
  filePath: (f) => webUtils.getPathForFile(f),
});
