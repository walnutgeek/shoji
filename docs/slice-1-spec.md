# Step 1 spec: prove the thesis

Status: agreed (2026-11-17). Part of [DESIGN.md](../DESIGN.md) build step 1; terms are defined in [GLOSSARY.md](../GLOSSARY.md).

**Question this step answers:** does visual push plus click-back beat reading terminal text?

It runs **alongside today's setup** (herdr, agent TUI, fresh, bash). It doesn't use hc, Electron, spaces, or the strip.

## Components

| Piece | Runs on | What it is |
|---|---|---|
| `shoji gateway` | remote box | Bun HTTP server. Stores artifacts, renders kit templates, queues reviews, and serves the viewer shell. |
| `shoji show` (also called as `show`) | remote box | The CLI agents call. Starts the gateway on first use if it isn't running. |
| `shoji view <box>` | daily driver | Opens an SSH port-forward and an isolated Chromium app window on the gateway. |
| kit skill | agent config | Teaches claude and pi when and how to call `show`. |

Everything is one TypeScript code base, compiled with `bun build --compile` into one `shoji` binary. `show` is a symlink to it.

## Artifact storage and identity

```
~/.local/share/shoji/
  artifacts/<project>/<YYYY-MM-DD>-<slug>/
    meta.json            # kind, project, agent, title, created, versions
    v1/ v2/ ...          # one directory per show
  reviews/<id>.json      # review state and answer
  gateway.pid  gateway.port  gateway.log
```

- **Project**: the basename of the git top-level directory of the caller's working directory. If the caller isn't in a git repo, it's the basename of the working directory.
- **Slug**: given by the agent with `--slug`. Without one, it's derived from the title, plus a short suffix to keep it unique.
- **Versions**: showing the same `(project, slug)` again adds `v<N+1>`. The viewer reloads it in place and keeps the scroll position.
- **Agent label**: `$SHOJI_AGENT`, else herdr's pane id if one is in the environment, else empty.
- **Artifact id**: `<project>/<slug>`. **Review id**: a short `r<N>` that is unique on the box.

Static artifacts are never garbage-collected in step 1.

## `show` CLI

```
show page <path> [--slug S] [--title T]          # freeform HTML file or directory (index.html)
show card [--slug S] [--review] [--timeout SEC]  # decision card, JSON on stdin
show diff [--slug S] [--review] [--timeout SEC]  # diff walkthrough, JSON on stdin
show --await <rid> [--timeout SEC] [--json]      # wait for a pending review's answer
show list [--project P]                          # recent artifacts and pending reviews
```

- **Without `--review`**: prints the artifact URL and exits 0.
- **With `--review`**: waits for the answer, up to `--timeout`. The default is 100 s, kept under Claude Code's 2-minute bash limit.
  - **Exit 0, answered**: `r12 answered: B (Postgres)`, followed by the comment, if any, on the next lines.
  - **Exit 2, still pending**: `r12 pending — run: show --await r12`
  - **Exit 1, error**: a message on stderr.
- `--json` prints the answer object instead of text.

### Decision card input

```json
{
  "title": "Storage for job queue",
  "context": "One paragraph of markdown: why this decision is needed now.",
  "options": [
    {"key": "A", "label": "SQLite", "summary": "markdown", "pros": ["..."], "cons": ["..."]},
    {"key": "B", "label": "Postgres", "summary": "...", "pros": [], "cons": []}
  ],
  "recommend": "B",
  "why": "One or two sentences on the recommendation.",
  "allow_comment": true
}
```

- Rendering: options side by side, the recommended option starred, one pick button per option, an optional comment box, and keys `1`..`9` to pick.
- **Answer**: `{"rid": "r12", "pick": "B", "label": "Postgres", "comment": "..."}`. A card may also be answered with a comment only (`pick: null`).

### Diff walkthrough input

```json
{
  "title": "Retry logic for uploads",
  "repo": ".",                  // optional, default = cwd
  "base": "main",               // git diff <base> (working tree incl. uncommitted)
  "patch": null,                // alternatively a unified diff string; overrides base
  "summary": "markdown",
  "steps": [
    {"file": "src/upload.ts", "lines": [40, 72], "note": "markdown: what and why"},
    {"file": "src/upload.test.ts", "note": "..."}
  ]
}
```

- `show` computes the diff with `git diff <base>` in the agent's repo (untracked files included as additions, diff prefixes pinned so user git config can't change them), or uses `patch`. Agents never paste diffs.
- Rendering: diff2html, unified or side-by-side (toggle). Steps are shown in order with the note next to its hunk, and `←`/`→` move between steps. Changed files that no step mentions are listed at the end under "also changed".
- Each step has an optional comment box. With `--review`, the footer has **Approve** and **Request changes** buttons.
- **Answer**: `{"rid": "r13", "verdict": "approve" | "changes", "comments": [{"step": 2, "file": "...", "lines": [..], "text": "..."}]}`.
- Text form: `r13 answered: changes`, followed by one line per comment: `src/upload.ts:40-72: <text>`.

## Gateway

- Listens on `127.0.0.1:7717` only. If that port is busy it picks another and writes it to `gateway.port`.
- Auto-start: `show` checks the pidfile and the port. If the gateway isn't running, it starts `shoji gateway` detached and waits for the health endpoint.
- HTTP API (called only by the viewer shell and `show`):
  - `GET /` viewer shell
  - `GET /api/feed` (server-sent events): new artifacts and versions, reviews opened and answered
  - `GET /api/artifacts`, `GET /api/reviews?state=pending` (both also take `?project=`, added in step 2 for a space's viewer tile)
  - `POST /api/artifacts` (from `show`), `POST /api/reviews/:rid/answer` (from the shell)
  - `GET /api/reviews/:rid/wait?timeout=` (long poll, used by `show --await`)
  - `GET /a/<project>/<slug>/v<N>/...` artifact content
- No authentication. Access is limited to localhost on the box plus the SSH tunnel, the same trust boundary as the box account.

## Viewer shell

- **Sidebar**: pending reviews at the top, with age, then recent artifacts grouped by project (title, agent label, time). Clicking an entry opens it. *Replaced by [ADR 0006](./adr/0006-viewer-tabs-in-gateway-page.md) (2026-12-26): a strip of up to three viewer tabs, and the same lists in a history drawer.*
- **Main area**: the artifact inside `<iframe sandbox="allow-scripts">`, *without* `allow-same-origin`.
  - Template buttons send a `postMessage` to the shell, and **only the shell posts answers**.
  - Freeform pages render but cannot answer reviews.
- **Follow toggle**, on by default: a new show takes over the main area unless you clicked, typed, or scrolled in the last 10 s. Otherwise the entry just highlights in the sidebar. *Replaced by ADR 0006: there is no toggle; a new show opens in a new tab, selected unless you used the page in the last 10 s.*
- A new version of the artifact on screen reloads in place, keeping the scroll position.
- Back/forward history; keyboard navigation for the sidebar. *Replaced by ADR 0006: no back/forward; Alt+←/→ moves between tabs.*

## `shoji view <box>`

1. `ssh -N -L <localport>:localhost:<gateway port> <box>` in the background. The local port defaults to 7717 and is picked freely if busy.
2. Opens the browser in app mode with its own profile: `--app=http://localhost:<localport> --user-data-dir=~/.local/share/shoji/viewer-profile`.
   - On Linux it looks for chromium, brave, or google-chrome on `PATH`.
   - On macOS it looks for `/Applications/{Chromium,Brave Browser,Google Chrome}.app`.
3. When the window closes, the tunnel closes.

## Kit skill

The full manual (commands, JSON formats, exit codes) is printed by `show help`, so it always matches the installed binary. The skill stays short and points at it. It covers:
- **When to show**: decisions with more than one real option become a card. A finished change worth reviewing becomes a diff walkthrough. Anything better seen than read becomes a page.
- **The CLI** and the input formats above.
- **Exit codes**:
  - On exit 2, keep working on something that doesn't depend on the answer, or run `show --await` again.
  - Never guess an answer.
- **Treat comments as the user's feedback** on that artifact.
- **Keep text in the terminal short**: "Showed card r12: storage for job queue."

It is installed into `~/.claude/skills/shoji-kit/` and `~/.agents/skills/shoji-kit/` (read by pi).

## Distribution and platforms

- **Build targets**: `bun-linux-x64`, `bun-linux-arm64`, `bun-darwin-arm64`, `bun-darwin-x64`, all cross-compiled from Linux.
- **`scripts/install.sh <host>`**:
  1. Detects OS and architecture over SSH.
  2. Copies the binary with `scp` to `~/.local/bin/shoji` and symlinks `show`.
  3. On Darwin, runs `codesign --sign - ~/.local/bin/shoji`.
  4. Installs the kit skill.
- **CI (GitHub Actions)** on `ubuntu-latest` and `macos-latest`:
  1. Build and sign.
  2. Start the gateway.
  3. `show card --review` in the background.
  4. Answer it with `curl`.
  5. Check that `show` exits 0 with the expected text.

  macOS runs are billed at 10×, which is acceptable for a short smoke test.

## Step 1b (after the trial starts)

- **Nudge** (built, chosen in card r10): when a review is answered while no `show --await` is waiting, the gateway types `shoji: r12 answered — run: show --await r12` into the agent's herdr pane.
  - `show --review` records the pane, its `terminal_id` (from `herdr agent get`) and `HERDR_SOCKET_PATH` with the review.
  - The gateway waits 2 s, then checks every 3 s, for up to 6 h. Once herdr reports the agent `idle` or `done`, it sends the line with `herdr agent prompt`, which refuses an agent at an approval dialog.
  - It stops when the agent fetches the answer itself, or when the pane no longer runs that terminal. A killed `--await` doesn't count as listening.
  - The gateway picks the herdr binary itself (`SHOJI_HERDR`, inherited `HERDR_BIN_PATH`, `~/.local/bin/herdr`, `PATH`), never from a request, because anyone on the box's localhost can reach the gateway.
- `show table` (comparison table) and `show diagram` (mermaid) templates.

## Resolved questions

- pi's bash tool has no default timeout (pi 0.85.1), so the 100 s default fits both agents.
- herdr sets `HERDR_PANE_ID` in pane environments, so it serves as the agent label fallback.

## Trial: what counts as success (after one week)

- Most decision cards are answered in under 30 s without reading the agent terminal.
- At least one problem was caught in a diff walkthrough that would have been skimmed past in text.
- Turning it off feels like a loss.

If none of these hold, rethink before building step 2 (the Electron client).
