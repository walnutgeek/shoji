# Shoji

A workspace client for working alongside a farm of coding agents on remote machines: humans talk to agents by voice and text, agents answer by showing things.

## Workspace

**Space**:
A named working context in the sidebar, usually one agent on one project, with its own set of tiles.
_Avoid_: Workspace, project, session

**Shell space**:
A space started with a shell instead of an agent; an agent tile can be added to it later.
_Avoid_: Empty space, agentless space

**Project**:
The repository or directory an agent works in; artifacts are grouped by it. A space usually works on one project, but the two are different things.
_Avoid_: Repo, workdir

**Home machine**:
The machine a space's agent runs on, and the default target for new tiles in that space.
_Avoid_: Host, server

**Tile**:
One rectangular item in a space's main area, such as a terminal or a viewer.
_Avoid_: Pane, window, split, tab

**Strip**:
The bar that lists every tile in a space, visible and folded alike.
_Avoid_: Tab bar, pane bar, dock, taskbar

**Folded**:
The state of a tile that is hidden from the main area but still alive and listed in the strip.
_Avoid_: Minimized, parked, hidden, closed

**Unfold**:
To bring a folded tile back into the main area, which triggers a relayout.
_Avoid_: Restore, expand, maximize

**Pinned**:
The property of a tile that is never folded automatically.
_Avoid_: Sticky, locked

**Auto-fold**:
Folding of the least recently used unpinned tile when visible tiles no longer fit.
_Avoid_: Eviction, auto-minimize

**Badge**:
A marker on a tile in the strip or on a space in the sidebar saying an agent wants attention there.
_Avoid_: Notification, alert

## Agent communication

**Viewer**:
A tile showing a browser that an agent pushes artifacts into.
_Avoid_: Browser pane, preview, web view

**Artifact**:
One thing an agent shows a human in a viewer, either a static page or a live server.
_Avoid_: Output, report, page

**Live artifact**:
An artifact backed by a running process, such as a dashboard or a prototype app.
_Avoid_: Dynamic artifact, server

**Show**:
An agent pushing an artifact, or a new version of one, into a viewer.
_Avoid_: Publish, display, open

**Review**:
An artifact that asks the human for a response and stays pending until answered.
_Avoid_: Approval, question, prompt

**Decision card**:
A review that offers a few options with the agent's recommendation and lets the human pick one.
_Avoid_: Poll, choice dialog

**Feedback**:
What a human sends back to an agent from a viewer: an answer to a review, a selection, or a comment.
_Avoid_: Response, reply, input

**Nudge**:
A short line typed into an agent's terminal telling it that feedback is waiting.
_Avoid_: Ping, notification

**Kit**:
The standard set of artifact templates agents are taught to use.
_Avoid_: Components, widgets, library

## Machines

**Box**:
A machine a Shoji client connects to, over ssh (by a host name from your ssh config) or `local` for this one, where hc, the shared doc and the gateway run. A space's home machine is a box.
_Avoid_: Host, server, remote

**Gateway**:
The per-machine service that serves artifacts, runs live artifacts, and collects feedback.
_Avoid_: Artifact server, proxy, bridge

**Agent entry**:
One agent a box offers, named (`claude`, `claude-ultra`, `aider`). It has a kind (claude, pi or other), which says how its status is reported, and its own command and environment. A box lists its entries in its `box.json`, else offers the agents found on it. A space remembers its entry by name.
_Avoid_: Agent kind (that is only one field of an entry), profile, preset

**Agent status**:
What an agent reports about itself: idle, working, blocked, done, or error. As shown, done means the agent finished while you weren't looking at it, and becomes idle once you look.
_Avoid_: State, activity
