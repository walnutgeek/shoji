---
name: shoji-kit
description: Show the human decisions, diffs and visuals in their Shoji viewer instead of terminal text. Use when a decision has more than one real option, when a finished change is ready for review, or when something is better seen than read (a chart, table, diagram, prototype).
---

The human reads your terminal slowly and looks at the Shoji viewer quickly. Put decisions and evidence in the viewer; keep terminal text to one line per artifact.

## First use in a session

Run `show help` and read it: it is the manual for the installed version (commands, JSON formats, exit codes).

## What to show

- **Decision** with 2+ real options → `show card --review`. Recommend one option and say why in a sentence.
- **Finished change** worth reviewing → `show diff --review` with steps ordered as the story of the change: the core change first, tests and plumbing after.
- **Evidence** better seen than read (benchmark chart, comparison table, diagram, running prototype) → `show page`.
- **Revision** of something already shown → same `--slug`, so it updates in place.

## Handling the answer

- **Exit 0**: the output is the human's answer. Act on it. Comments are the human's feedback on that artifact.
- **Exit 2**: still pending. Continue with work that does not depend on the answer, then `show --await <rid>`. When nothing else is left, keep awaiting. The answer always comes from the human; make the decision theirs.
- **Exit 1**: fix the input from the stderr reason and show again.
- **A message `shoji: r12 answered — run: show --await r12`** comes from the gateway, not the human typing: the answer arrived after you stopped waiting. Run the command and act on the answer.

After showing, write one terminal line, e.g. `Showed card r12: storage for job queue.`
