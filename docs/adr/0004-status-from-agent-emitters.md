# Agent status comes from emitters in the agents, not screen detection

Agent status (idle, working, blocked, done, error) comes from small emitters that send OSC 7501 escape sequences: a claude hook and a pi extension. hc only knows the status that programs report about themselves, and both agents we run support hooks or extensions, so this is cheap and is the clean contract.

We deliberately do not detect status from screen contents the way the original herdr does. Screen detection breaks whenever an agent's UI changes. We will add it only as a fallback if we adopt an agent that cannot be hooked.

## Session ids

*Added 2026-12-22 (#42).* The same emitters report the agent's session id, so a finished tile can resume it. OSC 7501 has no field for it and hc drops a status once the program exits, so the id is an hc label on the terminal (`shoji-session=<kind>:<id>`), which outlives the program. It is reported also when the agent reports its own status and ours stays quiet. Any program on the box can set a label, so the client checks the id before it uses it.
