# show — push artifacts to the human's Shoji viewer

The human sees artifacts in a browser viewer next to your terminal and can answer reviews there.
The gateway starts on first use; artifacts are grouped by project (your git repo name).

## Commands

    show card [--slug S] [--review] [--timeout SEC] [--json]   < card.json
    show diff [--slug S] [--review] [--timeout SEC] [--json]   < diff.json
    show page <file.html|file.md|dir> [--slug S] [--title T]
    show --await <rid> [--timeout SEC] [--json]
    show list

`--slug` names the artifact. Showing the same slug again publishes a new version in place;
reuse the slug when you revise something, pick a new one for a new topic.

## Exit codes and output with --review / --await

- 0  answered. Card: `r12 answered: B (Postgres)`, then the comment if any.
     Diff: `r13 answered: approve|changes`, then one `file:start-end: comment` line per comment.
- 2  still pending after --timeout (default 100 s): `r12 pending — run: show --await r12`
- 1  error, reason on stderr. This includes a review superseded because the same slug was shown
     again before the human answered: await the new version's rid instead.

Without --review, prints `showed <kind> <project>/<slug> v<N>: <url>` and exits 0.

If the human answers while no `show --await` is running and you run in an hc terminal or a herdr
pane, the gateway types `shoji: r12 answered — run: show --await r12` into it once you are idle
or done. Run it.

## card.json — a decision with options

    {
      "title": "Storage for job queue",
      "context": "markdown: why this decision is needed now",
      "options": [
        {"key": "A", "label": "SQLite", "summary": "markdown", "pros": ["..."], "cons": ["..."]},
        {"key": "B", "label": "Postgres", "summary": "...", "pros": [], "cons": []}
      ],
      "recommend": "B",
      "why": "one or two sentences",
      "allow_comment": true
    }

2+ options with unique keys; `recommend` must be one of the keys. The human may answer with a
comment and no pick: then the output is `r12 answered: comment only` plus the comment.

## diff.json — a walkthrough of a change

    {
      "title": "Retry logic for uploads",
      "base": "main",              // diff against this ref, working tree incl. untracked files
      "repo": ".",                 // optional
      "patch": null,               // or a unified diff string instead of base
      "summary": "markdown",
      "steps": [
        {"file": "src/upload.ts", "lines": [40, 72], "note": "markdown: what and why"},
        {"file": "src/upload.test.ts", "note": "..."}
      ]
    }

The diff is computed from git; you supply only the order and the story. `lines` are new-file line
numbers and narrow the step to the overlapping hunks. Changed files no step mentions are shown at
the end under "also changed".

## page

Any self-contained HTML file, or a directory with index.html. It renders sandboxed: scripts run,
but it has no access to the viewer and cannot answer reviews.

A markdown file (`.md`, `.markdown`) is rendered as a page in the viewer's styles, titled by its
first `# ` heading unless --title says otherwise. Only the file is taken: its relative links and
images don't work in the page.
