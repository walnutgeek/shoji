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

**Column**:
One to three tiles stacked top to bottom in a space's main area; a space's tiles form a row of columns. Columns are shared by every client; whether one is folded is per client.
_Avoid_: Stack, group, split

**Floor**:
The narrowest a tile type lets its column be (one width for terminals, one for viewers); a column's floor is the largest of its tiles'. Nothing goes below it.
_Avoid_: Default width, minimum window size

**Width limits**:
A column's minimum and maximum width, set by you and shared by every client. An unset minimum is the floor; an unset maximum is none. A column shown alone fills the room whatever its maximum.
_Avoid_: Size constraints, bounds

**Folded**:
The state of a column that you have reduced to a spine in its place in the row; its tiles are still alive.
_Avoid_: Minimized, parked, hidden, closed, collapsed

**Unfold**:
To bring a folded or auto-folded column back to full size in its place in the row.
_Avoid_: Restore, expand, maximize

**Spine**:
The thin vertical bar a folded or auto-folded column becomes, with its tiles' names written along it.
_Avoid_: Strip, tab, rail

**Pinned**:
The property of a tile whose column is auto-folded last; a column counts as pinned if any of its tiles is.
_Avoid_: Sticky, locked

**Auto-fold**:
Reducing a column to a spine because the columns no longer fit, starting with the one farthest from the focused column.
_Avoid_: Eviction, auto-minimize

**Auto-folded**:
The state of a column reduced to a spine for lack of room; unlike a folded column, it comes back by itself when there is room.
_Avoid_: Squeezed out, hidden

**Badge**:
A marker on a tile (its name on a spine, or its header) or on a space in the sidebar saying an agent wants attention there.
_Avoid_: Notification, alert

**+ tile dialog**:
The list that asks what a new tile is (one of the box's agent entries, a shell or a viewer), opened where the tile will go.
_Avoid_: Picker, menu, launcher

**Agent session**:
One conversation of an agent program, which the program itself can resume later. Only ever about an agent: a space is not a session.
_Avoid_: Chat, thread, history

**Finished strip**:
The bar under a terminal tile's last screen once its program has ended, saying how it ended and offering to resume its agent's session, start again in the same tile, or close it.
_Avoid_: Exit banner, restart prompt, overlay

## Agent communication

**Viewer**:
A tile showing a browser that an agent pushes artifacts into.
_Avoid_: Browser pane, preview, web view

**Viewer tab**:
One artifact open in a viewer, which holds at most three. A new version of an artifact replaces it in its tab; a new artifact opens a new tab, and the least recently used one goes to history.
_Avoid_: Page, slot (and don't call a tile or a spine a tab)

**History**:
The pull-out over a viewer listing its project's pending reviews and recent artifacts; picking one opens it in a viewer tab.
_Avoid_: Sidebar, recent list, back stack

**Buried review**:
A pending review that is not in any of its viewer's tabs, only in history; the viewer keeps a count of them in sight.
_Avoid_: Hidden review, lost review

**Artifact**:
One thing an agent shows a human in a viewer, either a static page or a live server.
_Avoid_: Output, report, page

**Live artifact**:
An artifact backed by a running process, such as a dashboard or a prototype app.
_Avoid_: Dynamic artifact, server

**Box server**:
A server an agent started on a box and that only the box can reach, such as a dev server on its `localhost`. Clicking a link to one opens it in a viewer tab through the box's gateway. It is not an artifact: nothing showed it, it is not in history, and the gateway neither starts nor stops it.
_Avoid_: Live artifact (the gateway runs those), dev server, forwarded port

**Back and forward**:
A box server tab's own list of the pages it went to, which its ← → and the browser keys walk; no other tab's. Artifact tabs have none.
_Avoid_: History (that is the pull-out), session history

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

**Attachment**:
A file a human hands to a terminal tile, such as a screenshot or a recording, that lands on that tile's box and is referred to there by its path. Unlike feedback, it answers nothing; it lasts only as long as the terminal.
_Avoid_: Upload, paste, file drop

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
