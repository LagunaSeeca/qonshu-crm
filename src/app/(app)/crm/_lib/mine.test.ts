import { describe, it, expect } from "vitest";
import { resolveBoardMineOnly, resolveListMineOnly, mineParam, BOARD_MINE_DEFAULT, LIST_MINE_DEFAULT } from "./mine";

// The board and the list DELIBERATELY default differently. If one of these fails because someone
// "unified" them, read the comment in mine.ts before changing the test.
describe("only-mine defaults", () => {
  it("board is ON unless ?mine=0", () => {
    expect(resolveBoardMineOnly(undefined)).toBe(true);
    expect(resolveBoardMineOnly("1")).toBe(true);
    expect(resolveBoardMineOnly("0")).toBe(false);
  });
  it("list is OFF unless ?mine=1", () => {
    expect(resolveListMineOnly(undefined)).toBe(false);
    expect(resolveListMineOnly("0")).toBe(false);
    expect(resolveListMineOnly("1")).toBe(true);
  });
  it("the URL carries mine only when it differs from the surface default", () => {
    expect(mineParam(true, BOARD_MINE_DEFAULT)).toBeNull();
    expect(mineParam(false, BOARD_MINE_DEFAULT)).toBe("0");
    expect(mineParam(false, LIST_MINE_DEFAULT)).toBeNull();
    expect(mineParam(true, LIST_MINE_DEFAULT)).toBe("1");
  });
});
