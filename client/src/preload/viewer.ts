// The viewer page's preload (#53, ADR 0006): a viewer tile's `WebContentsView` loads it into the
// gateway's viewer page, in its main frame only (artifact and box server frames never get it:
// `nodeIntegrationInSubFrames` stays off). It gives the page back, forward and refresh for its
// selected box server tab, which Electron main keeps (`client/src/main/viewers.ts`), and nothing
// else. The page works without it, as in a plain browser, with no buttons.
import { contextBridge, ipcRenderer } from "electron";
import type { ViewerNav } from "../shared/viewer-nav";

const nav: ViewerNav = {
  nav: (to) => ipcRenderer.send("viewer-nav:go", to),
  select: (port) => ipcRenderer.send("viewer-nav:select", port),
  onState: (cb) => void ipcRenderer.on("viewer-nav:state", (_e, state) => cb(state)),
};

contextBridge.exposeInMainWorld("shojiViewer", nav);
