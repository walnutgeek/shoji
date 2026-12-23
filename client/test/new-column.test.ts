// Where a new column of yours will go: the line that marks it, and the + tile dialog over that line.
import { describe, expect, test } from "vitest";
import type { Arrangement } from "../src/layout/columns";
import { newColumnLine, placeOver } from "../src/layout/new-column";

/** Three columns in a 1008 x 600 main area, 4 px apart, the middle one a spine. */
const arranged: Arrangement = {
  overflow: false,
  columns: [
    { id: "ca", spine: false, x: 0, width: 480, tiles: [] },
    { id: "cb", spine: true, x: 484, width: 24, tiles: [] },
    { id: "cc", spine: false, x: 512, width: 496, tiles: [] },
  ],
};
const size = { width: 1008, height: 600 };

describe("the line where the new column goes", () => {
  test("is in the gap right of the focused column, the main area's full height", () => {
    // The gap after ca is 480 to 484: its middle is 482, and the line is 8 wide.
    expect(newColumnLine(arranged, size, "ca")).toEqual({ x: 478, y: 0, width: 8, height: 600 });
    expect(newColumnLine(arranged, size, "cb")).toEqual({ x: 506, y: 0, width: 8, height: 600 });
  });

  test("right of the last column is the row's end, kept inside the main area; so with no column focused", () => {
    const end = { x: 1000, y: 0, width: 8, height: 600 };
    expect(newColumnLine(arranged, size, "cc")).toEqual(end);
    expect(newColumnLine(arranged, size, undefined)).toEqual(end);
  });

  test("with no columns there is none", () => {
    expect(newColumnLine({ columns: [], overflow: false }, size, undefined)).toBeNull();
  });
});

describe("the dialog's place", () => {
  const window = { width: 1200, height: 700 };

  test("is centred on the point it goes over", () => {
    expect(placeOver({ x: 600, y: 350 }, { width: 300, height: 200 }, window)).toEqual({ x: 450, y: 250 });
  });

  test("is shifted to stay inside the window, 8 px from its edges", () => {
    expect(placeOver({ x: 1190, y: 350 }, { width: 300, height: 200 }, window)).toEqual({ x: 892, y: 250 });
    expect(placeOver({ x: 20, y: 690 }, { width: 300, height: 200 }, window)).toEqual({ x: 8, y: 492 });
  });

  test("in a window too small for it, starts at the top left", () => {
    expect(placeOver({ x: 100, y: 50 }, { width: 300, height: 200 }, { width: 200, height: 100 })).toEqual({ x: 8, y: 8 });
  });
});
