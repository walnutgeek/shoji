# Gateway runs as an hc terminal, reached over the same SSH connection

Each remote machine runs one gateway. The gateway serves static artifacts, runs live artifacts, and collects reviews and feedback. It runs **as an hc terminal**, so hc supervises and restarts it, and the client reaches it through a port-forward on the same SSH connection that carries hc. Only the client talks to the gateway. Agents reach it through the `show` CLI.

This means one connection per machine and no extra ports exposed on the network. It adds no trust boundary beyond SSH, because hc's socket already amounts to a shell for that account.

## Considered Options

- **A separate daemon on its own tunnel or Tailscale port.** Rejected: more connections to manage, and a network-reachable surface.
- **Artifacts pushed through hc `doc`s and `file.*` only.** Rejected: live artifacts such as dashboards and prototypes need an HTTP port anyway.
