// The text field (ticket 20): what a typed name commits, as the font setting takes it. No DOM.
import { describe, expect, test } from "vitest";
import { checkName } from "../src/forms/text-field";
import { settingProblem } from "../src/settings/settings";

const font = (v: string) => settingProblem("terminal.font", v);

describe("checking a typed name", () => {
  test("a name is committed without the spaces around it", () => {
    expect(checkName("Fira Code", font)).toEqual({ commit: "Fira Code" });
    expect(checkName("  Hack ", font)).toEqual({ commit: "Hack" });
  });

  test("blank or too long is refused with the rule's words", () => {
    expect(checkName("", font)).toEqual({ problem: "a name, up to 100 characters" });
    expect(checkName("   ", font)).toEqual({ problem: "a name, up to 100 characters" });
    expect(checkName("x".repeat(101), font)).toEqual({ problem: "a name, up to 100 characters" });
  });
});
