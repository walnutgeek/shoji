import { contextBridge, ipcRenderer } from "electron";
import type { ShojiApi } from "../shared/api";

const api: ShojiApi = {
  tile: {
    open: (size) => ipcRenderer.invoke("tile:open", size),
    onData: (cb) => void ipcRenderer.on("tile:data", (_e, bytes: Uint8Array) => cb(bytes)),
    onEnd: (cb) => void ipcRenderer.on("tile:end", (_e, ended) => cb(ended)),
    onLink: (cb) => void ipcRenderer.on("tile:link", (_e, state) => cb(state)),
    input: (data) => ipcRenderer.send("tile:input", data),
    resize: (size) => ipcRenderer.send("tile:resize", size),
    consumed: (bytes) => ipcRenderer.send("tile:consumed", bytes),
  },
};

contextBridge.exposeInMainWorld("shoji", api);
