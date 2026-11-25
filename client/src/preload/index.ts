import { contextBridge, ipcRenderer } from "electron";
import type { ShojiApi } from "../shared/api";

const api: ShojiApi = {
  spaces: {
    state: () => ipcRenderer.invoke("spaces:state"),
    onState: (cb) => void ipcRenderer.on("spaces:state", (_e, state) => cb(state)),
    create: (opts) => ipcRenderer.invoke("spaces:create", opts),
    addShell: (spaceId, opts) => ipcRenderer.invoke("spaces:add-shell", spaceId, opts),
    addAgent: (spaceId, opts) => ipcRenderer.invoke("spaces:add-agent", spaceId, opts),
    setPinned: (tileId, pinned) => ipcRenderer.invoke("spaces:pin", tileId, pinned),
  },
  layout: {
    load: () => ipcRenderer.invoke("layout:load"),
    save: (spaceId, layout) => ipcRenderer.send("layout:save", spaceId, layout),
  },
  tile: {
    attach: (id, size) => ipcRenderer.invoke("tile:attach", id, size),
    detach: (id) => ipcRenderer.invoke("tile:detach", id),
    read: (id) => ipcRenderer.invoke("tile:read", id),
    closeCheck: (id) => ipcRenderer.invoke("tile:close-check", id),
    close: (id) => ipcRenderer.invoke("tile:close", id),
    onData: (cb) => void ipcRenderer.on("tile:data", (_e, id: string, bytes: Uint8Array) => cb(id, bytes)),
    onEnd: (cb) => void ipcRenderer.on("tile:end", (_e, id: string, ended) => cb(id, ended)),
    onLink: (cb) => void ipcRenderer.on("tile:link", (_e, id: string, state) => cb(id, state)),
    input: (id, data) => ipcRenderer.send("tile:input", id, data),
    resize: (id, size) => ipcRenderer.send("tile:resize", id, size),
    consumed: (id, bytes) => ipcRenderer.send("tile:consumed", id, bytes),
  },
};

contextBridge.exposeInMainWorld("shoji", api);
