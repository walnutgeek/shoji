// The packaged app's smoke test tells a sandboxed renderer from its /proc/<pid>/status. Pure.
import { expect, test } from "vitest";
import { linuxSandbox } from "../src/main/sandbox-check";

const status = (seccomp: string, nspid: string) =>
  `Name:\tshoji-app\nUmask:\t0022\nState:\tS (sleeping)\nNSpid:\t${nspid}\nNoNewPrivs:\t1\nSeccomp:\t${seccomp}\nSeccomp_filters:\t2\n`;

test("a sandboxed renderer: a seccomp filter and a PID namespace of its own", () => {
  expect(linuxSandbox(status("2", "48211\t3"))).toEqual({ seccomp: true, pidNamespace: true });
});

test("--no-sandbox: neither", () => {
  expect(linuxSandbox(status("0", "48211"))).toEqual({ seccomp: false, pidNamespace: false });
});

test("a status without the fields (an old kernel) proves nothing", () => {
  expect(linuxSandbox("Name:\tx\n")).toEqual({ seccomp: false, pidNamespace: false });
});
