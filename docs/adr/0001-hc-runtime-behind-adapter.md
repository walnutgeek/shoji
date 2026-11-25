# hc as the terminal runtime, behind an adapter

Shoji uses herdr-core (`hc`) for remote terminals instead of writing its own runtime or extending herdr-app. hc already provides:
- terminals that survive disconnects and runtime restarts
- a JSON-RPC protocol carried over SSH stdio
- merging several machines into one view, with addresses like `box/t7`
- attach with a first screen paint and flow control
- events and versioned `doc` storage

The client talks to hc only through a runtime adapter, and stores its layout in its own `doc` key rather than herdr-app's unpublished `herdr-app` document. The reason is that hc is a 0.x preview that changes every few days and has a single maintainer.

## Considered Options

- **Extend herdr-app.** Rejected: its mods cannot use HTML or a web view, its layout model is tabs and splits, and changes to its core are tightly gated by the maintainer.
- **Drive the original herdr server.** Rejected: its terminal stream (`herdr terminal session control`) carries herdr's own redrawn screen rather than the program's output, which costs xterm.js its native scrollback, selection and search. Its split-tree workspace model conflicts with Shoji's row-of-columns, auto-fold layout. And it is in maintenance mode, while its maintainer builds the new app on hc.
  - *Correction (2026-11-24):* this first said herdr's socket is local only. Since 0.9, herdr can be driven over SSH stdio (`--machine`, a remote API bridge), so that is no longer a reason.
- **Write our own runtime.** Rejected: it would rebuild exactly what hc already does (terminal holders, reattach and repaint, flow control, machine merging).

## Consequences

- We write a TypeScript hc client: the RPC layer is generated from hc's OpenRPC schema, and the binary frame handling (about 7 frame kinds) is written by hand.
- If hc stalls or breaks, a different backend can be swapped in behind the adapter without touching layout or viewer code.
