import { describe, expect, it } from "vitest";
import { dirCellsFrom } from "../src/activity/directoryCells";
import type { DirectoryRow } from "../src/activity/clock";

const row = (n: number, extra: Partial<DirectoryRow> = {}): DirectoryRow => ({ row: n, name: `Name ${n}`, subunit: "", status: "", lastDancer: "", lastMM: "", discord: "", ...extra });

describe("the Directory's when2dance column", () => {
  it("keeps each linked person's row, Name and tab", () => {
    const rows = [row(2, { when2dance: " Mimi " }), row(3, { when2dance: "" })];
    const cells = dirCellsFrom(rows, { byUser: new Map([["201", rows[0]!], ["202", rows[1]!]]) }, new Date("2026-12-23T13:43:00Z"));
    expect(cells.has.w2d).toBe(true);
    expect(cells.users).toEqual({ "201": { row: 2, name: "Name 2", w2d: "Mimi" }, "202": { row: 3, name: "Name 3", w2d: "" } });
  });

  it("an older Code.gs, or a sheet without the column, reads as no column (so nothing is written)", () => {
    const rows = [row(2)];
    expect(dirCellsFrom(rows, { byUser: new Map([["201", rows[0]!]]) }, new Date()).has.w2d).toBe(false);
  });
});
