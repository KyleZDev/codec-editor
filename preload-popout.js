const {contextBridge, ipcRenderer} = require("electron");

contextBridge.exposeInMainWorld("popout", {
    dock: url => ipcRenderer.send("popout:action", "dock", url),
    external: url => ipcRenderer.send("popout:action", "external", url),
    onReload: fn => ipcRenderer.on("popout:reload", () => fn()),
    onNavigate: fn => ipcRenderer.on("popout:navigate", (_e, url) => fn(url))
});
