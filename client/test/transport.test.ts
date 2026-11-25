// How the client starts hc's `connect`: nothing but stdio passes from the client to hc.
import { spawnSync } from "node:child_process";
import { describe, expect, test } from "vitest";
import { withoutInheritedFds } from "../src/runtime/hc/transport";

describe("local transport", () => {
  test("a program run without inherited fds gets only stdin, stdout and stderr", () => {
    // fd 3 stands in for the fds Electron leaks (not close-on-exec). The program writes to it.
    const probe = ["sh", "-c", "echo leaked >&3"];
    const reached = (cmd: string, args: string[]) =>
      String(spawnSync(cmd, args, { stdio: ["ignore", "ignore", "ignore", "pipe"], encoding: "utf8" }).output[3] ?? "");
    expect(reached(probe[0]!, probe.slice(1))).toBe("leaked\n"); // a plain child has it
    expect(reached(...withoutInheritedFds(probe))).toBe("");
    // The program itself still runs, with its arguments and stdio.
    const [cmd, args] = withoutInheritedFds(["sh", "-c", 'echo "$1"', "sh", "a b"]);
    expect(spawnSync(cmd, args, { encoding: "utf8" }).stdout).toBe("a b\n");
  });
});
