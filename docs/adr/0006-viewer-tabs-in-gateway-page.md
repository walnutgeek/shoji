# Viewer tabs live in the gateway's page, and only artifacts open in them

A viewer works like a browser the agent drives. It has up to three **viewer tabs**, a **history** pull-out and a count of **buried reviews**. All of this is built into the gateway's viewer page (`src/viewer/shell.ts`), where each tab is a sandboxed iframe. It is not built as Electron views in the client. Only gateway (artifact) URLs ever open in a tab. Any other link, whether clicked in a terminal or in an artifact, opens in the everyday browser.

The reason is to keep the security model and the answer path as they are. Only the shell page talks to the answer API. Artifacts run at an opaque origin and can only `postMessage`, and an answer is accepted only from the frame showing that exact review. Tabs as iframes keep all of that. They also keep the viewer working in a plain browser (`show` prints a URL), not only inside Shoji. Most outside sites refuse to be framed anyway, so "the viewer shows artifacts" is a boundary we keep on purpose, not a gap.

Decided in the grill of 2026-12-26 (the viewer's side panel took too much room, and terminal links popped a bare Electron window).

## Considered Options

- **One Electron `WebContentsView` per tab, chrome in the client renderer.** Plain browsing would work there, and it is what DESIGN.md's step 3 had in mind ("moving the viewer's chrome out of its page"). Rejected for now: tabs, history, follow and the answer path would all have to move into the client. The viewer would also stop working in a plain browser, and the job would be several times larger than what the room problem needs.
- **Outside links open in a viewer tab.** Rejected: that needs the option above, and it would make the viewer into a general-purpose browser rather than the agent's browser.
- **Per-tab back/forward.** Rejected: a tab is one artifact whose versions update in place, so history is the pull-out. This still holds for artifact tabs; a box server tab, where you click from page to page, has back and forward since #53 (see Consequences).

## Consequences

- The client tells a viewer to open an artifact through the page's URL fragment, which changes without a reload. A gateway older than this change ignores it and keeps showing what it showed.
- Remote-box `localhost:<port>` links (a dev server on the box) don't work from a terminal click yet. Routing them through the gateway as live artifacts is a separate piece of work.
- The viewer page gains a minimal preload, and the strip gains back, forward and refresh (← → ↻) for box server tabs (ADR 0007). A box server tab is a cross-origin frame, so the page can't reach its history, and `history.back()` in the frame would walk the page's whole session history, stepping back in another, hidden tab. So Electron main keeps each box server tab's own list of pages (capped at 50, on that tab's `p<port>.localhost` host only, for as long as the viewer tile lives), and goes back and forward with `location.replace` in that frame. The preload (`client/src/preload/viewer.ts`) runs in the page's main frame only, never in an artifact or box server frame, and exposes only `nav`, the selected tab, and main's word on it; main takes these calls only from that frame. The keys (Cmd+[ / Cmd+] / Cmd+R on macOS, Alt+← / Alt+→ / Ctrl+R and F5 on Linux) are caught only while a box server tab is selected; otherwise they reach the page. In a plain browser the page has no preload and no buttons. The tab's tooltip, and where it reopens after an outage or a rebuild reload, follow the page it is on, not the link clicked. *Added 2026-12-27 (#53).*
