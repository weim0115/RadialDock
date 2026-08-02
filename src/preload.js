const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("radialDock", {
  scanApps: () => ipcRenderer.invoke("apps:scan"),
  systemApps: () => ipcRenderer.invoke("apps:system"),
  chooseApp: () => ipcRenderer.invoke("apps:choose"),
  loadConfig: () => ipcRenderer.invoke("config:load"),
  saveConfig: (config) => ipcRenderer.invoke("config:save", config),
  shortcutStatus: () => ipcRenderer.invoke("shortcuts:status"),
  testLauncher: () => ipcRenderer.invoke("launcher:test"),
  testLauncherMode: (mode) => ipcRenderer.invoke("launcher:testMode", mode),
  launcherDebugState: () => ipcRenderer.invoke("launcher:debugState"),
  hideLauncher: () => ipcRenderer.invoke("launcher:hide"),
  launchApp: (appInfo) => ipcRenderer.invoke("apps:launch", appInfo),
  onShortcutStatus: (callback) => {
    ipcRenderer.on("shortcuts:status", (_event, status) => callback(status));
  },
  onLauncherShow: (callback) => {
    ipcRenderer.on("launcher:show", (_event, payload) => callback(payload));
  },
  onLauncherRelease: (callback) => {
    ipcRenderer.on("launcher:release", () => callback());
  },
  onLauncherPointer: (callback) => {
    ipcRenderer.on("launcher:pointer", (_event, point) => callback(point));
  }
});
