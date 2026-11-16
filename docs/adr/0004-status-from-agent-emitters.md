# Agent status comes from emitters in the agents, not screen detection

Agent status (idle, working, blocked, done, error) comes from small emitters that send OSC 7501 escape sequences: a claude hook and a pi extension. hc only knows the status that programs report about themselves, and both agents we run support hooks or extensions, so this is cheap and is the clean contract.

We deliberately do not detect status from screen contents the way the original herdr does. Screen detection breaks whenever an agent's UI changes. We will add it only as a fallback if we adopt an agent that cannot be hooked.
