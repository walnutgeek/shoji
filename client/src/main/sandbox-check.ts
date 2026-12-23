// Whether a Linux renderer really runs in Chromium's sandbox, from its /proc/<pid>/status (readable
// by its own user without ptrace rights). Both of Chromium's Linux sandboxes, the user-namespace one
// and the setuid chrome-sandbox, put renderers in their own PID namespace (two pids on `NSpid:`)
// and under a seccomp-bpf filter (`Seccomp: 2`). With --no-sandbox, or when the sandbox couldn't
// start, neither holds. Pure: smoke.ts reads the file.

export interface LinuxSandbox {
  /** `Seccomp: 2`: a seccomp-bpf filter is on. */
  seccomp: boolean;
  /** `NSpid:` lists more than one pid: the process is in a PID namespace of its own. */
  pidNamespace: boolean;
}

export function linuxSandbox(status: string): LinuxSandbox {
  const field = (name: string) => status.match(new RegExp(`^${name}:\\s*(.*)$`, "m"))?.[1]?.trim() ?? "";
  return {
    seccomp: field("Seccomp") === "2",
    pidNamespace: field("NSpid").split(/\s+/).filter(Boolean).length > 1,
  };
}
