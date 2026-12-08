import { contextBridge, ipcRenderer } from "electron";
import type { ShojiApi } from "../shared/api";

const api: ShojiApi = {
  box: {
    list: () => ipcRenderer.invoke("boxes:list"),
    onList: (cb) => void ipcRenderer.on("boxes:list", (_e, list) => cb(list)),
    add: (box) => ipcRenderer.invoke("boxes:add", box),
    remove: (box) => ipcRenderer.invoke("boxes:remove", box),
    setCollapsed: (box, collapsed) => ipcRenderer.send("boxes:collapse", box, collapsed),
    lastSpace: () => ipcRenderer.invoke("window:last-space"),
    setLastSpace: (key) => ipcRenderer.send("window:set-last-space", key),
    link: (box) => ipcRenderer.invoke("box:link", box),
    onLink: (cb) => void ipcRenderer.on("box:link", (_e, link) => cb(link)),
    onShown: (cb) => void ipcRenderer.on("box:shown", (_e, box: string, shown) => cb(box, shown)),
  },
  spaces: {
    state: (box) => ipcRenderer.invoke("spaces:state", box),
    onState: (cb) => void ipcRenderer.on("spaces:state", (_e, state) => cb(state)),
    create: (box, opts) => ipcRenderer.invoke("spaces:create", box, opts),
    completeDir: (box, typed) => ipcRenderer.invoke("spaces:complete-dir", box, typed),
    rename: (box, spaceId, name) => ipcRenderer.invoke("spaces:rename", box, spaceId, name),
    remove: (box, spaceId) => ipcRenderer.invoke("spaces:remove", box, spaceId),
    addShell: (box, spaceId, opts) => ipcRenderer.invoke("spaces:add-shell", box, spaceId, opts),
    addAgent: (box, spaceId, opts) => ipcRenderer.invoke("spaces:add-agent", box, spaceId, opts),
    addViewer: (box, spaceId, opts) => ipcRenderer.invoke("spaces:add-viewer", box, spaceId, opts),
    adoptColumns: (box, spaceId, columns) => ipcRenderer.invoke("spaces:adopt-columns", box, spaceId, columns),
    clearWidthLimits: (box, spaceId, columnId) => ipcRenderer.invoke("spaces:clear-width-limits", box, spaceId, columnId),
    moveTile: (box, tileId, drop, cell) => ipcRenderer.invoke("spaces:move-tile", box, tileId, drop, cell),
    moveColumn: (box, spaceId, columnId, index) => ipcRenderer.invoke("spaces:move-column", box, spaceId, columnId, index),
    pickerOpened: (box) => ipcRenderer.send("spaces:picker-opened", box),
    setPinned: (box, tileId, pinned) => ipcRenderer.invoke("spaces:pin", box, tileId, pinned),
    setHeights: (box, spaceId, columnId, heights) => ipcRenderer.invoke("spaces:set-heights", box, spaceId, columnId, heights),
    setWidthLimits: (box, spaceId, columnId, limits) => ipcRenderer.invoke("spaces:set-width-limits", box, spaceId, columnId, limits),
    place: (box, terminal, spaceId, opts) => ipcRenderer.invoke("spaces:place", box, terminal, spaceId, opts),
  },
  layout: {
    load: (box) => ipcRenderer.invoke("layout:load", box),
    save: (box, spaceId, layout) => ipcRenderer.send("layout:save", box, spaceId, layout),
  },
  tile: {
    attach: (key, size, options) => ipcRenderer.invoke("tile:attach", key, size, options),
    detach: (key) => ipcRenderer.invoke("tile:detach", key),
    read: (key) => ipcRenderer.invoke("tile:read", key),
    put: (key, name, bytes) => ipcRenderer.invoke("tile:put", key, name, bytes),
    closeCheck: (key) => ipcRenderer.invoke("tile:close-check", key),
    close: (key, cell) => ipcRenderer.invoke("tile:close", key, cell),
    onData: (cb) => void ipcRenderer.on("tile:data", (_e, key: string, bytes: Uint8Array) => cb(key, bytes)),
    onEnd: (cb) => void ipcRenderer.on("tile:end", (_e, key: string, ended) => cb(key, ended)),
    onLink: (cb) => void ipcRenderer.on("tile:link", (_e, key: string, state) => cb(key, state)),
    input: (key, data) => ipcRenderer.send("tile:input", key, data),
    resize: (key, size) => ipcRenderer.send("tile:resize", key, size),
    consumed: (key, bytes) => ipcRenderer.send("tile:consumed", key, bytes),
  },
  viewer: {
    place: (key, rect) => ipcRenderer.send("viewer:place", key, rect),
    focus: (key) => ipcRenderer.send("viewer:focus", key),
    snapshot: (key) => ipcRenderer.invoke("viewer:snapshot", key),
    drop: (key) => ipcRenderer.send("viewer:drop", key),
    onKey: (cb) => void ipcRenderer.on("viewer:key", (_e, key: string, outcome) => cb(key, outcome)),
    onFocused: (cb) => void ipcRenderer.on("viewer:focused", (_e, key: string) => cb(key)),
    onUsed: (cb) => void ipcRenderer.on("viewer:used", (_e, key: string) => cb(key)),
  },
  clipboard: {
    write: (text) => ipcRenderer.send("clipboard:write", text),
  },
};

contextBridge.exposeInMainWorld("shoji", api);
