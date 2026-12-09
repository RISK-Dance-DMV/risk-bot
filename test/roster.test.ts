/**
 * The trainee list's rules: who's on it, what the morning check changes, and
 * what a coach's edit may set.
 */
import { describe, expect, it } from "vitest";
import {
  applyEdit,
  planSync,
  rosterText,
  syncNote,
  type MemberLike,
  type RosterRoles,
  type TraineeRecord,
} from "../src/trainees/roster";

const ids: RosterRoles = { club: "club", coach: "coach", hearts: "hearts", spades: "spades" };
const NOW = "2026-12-09T13:20:00.000Z";

const member = (id: string, roles: string[], extra: Partial<MemberLike> = {}): MemberLike => ({
  user: { id, username: `user${id}` },
  roles,
  joined_at: "2025-03-01T10:00:00.000Z",
  ...extra,
});

const record = (id: string, extra: Partial<TraineeRecord> = {}): TraineeRecord => ({
  discordId: id,
  name: `user${id}`,
  startedOn: "2025-03-01",
  cyclesCompleted: 2,
  cyclesSkipped: 1,
  excusedSkips: 0,
  status: "active",
  addedOn: "2026-01-01T00:00:00.000Z",
  addedBy: "sync",
  ...extra,
});

describe("who goes on the list", () => {
  it("adds Club members who aren't coaches, starting the day they joined", () => {
    const plan = planSync([], [member("1", ["club"]), member("2", ["club", "coach"]), member("3", [])], ids, NOW);
    expect(plan.added.map((r) => r.discordId)).toEqual(["1"]);
    expect(plan.added[0]).toMatchObject({ startedOn: "2025-03-01", status: "active", cyclesCompleted: 0, addedBy: "sync" });
  });

  it("skips bots, and anyone already in both Hearts and Spades", () => {
    const bot = member("4", ["club"], { user: { id: "4", bot: true } });
    const both = member("5", ["club", "hearts", "spades"]);
    expect(planSync([], [bot, both], ids, NOW).added).toEqual([]);
  });

  it("never re-adds someone already listed, whatever their status", () => {
    const plan = planSync([record("1", { status: "quit" })], [member("1", ["club"])], ids, NOW);
    expect(plan.added).toEqual([]);
  });

  it("uses the server nickname, then the display name, then the username", () => {
    const plan = planSync([], [member("1", ["club"], { nick: "Mimi", user: { id: "1", global_name: "M", username: "m" } })], ids, NOW);
    expect(plan.added[0]!.name).toBe("Mimi");
  });
});

describe("what the morning check changes", () => {
  it("graduates an active trainee who now holds both Hearts and Spades", () => {
    const plan = planSync([record("1")], [member("1", ["hearts", "spades"])], ids, NOW);
    expect(plan.graduated[0]!.patch).toMatchObject({ status: "graduated", graduatedBecause: "auditioned-out" });
  });

  it("flags, but doesn't change the status of, someone who lost the Club role or left", () => {
    const plan = planSync([record("1"), record("2")], [member("1", [])], ids, NOW);
    expect(plan.missing.map((m) => m.record.discordId)).toEqual(["1", "2"]);
    expect(plan.missing[0]!.patch).toEqual({ clubRoleMissingSince: NOW });
  });

  it("flags them once, not every morning", () => {
    const plan = planSync([record("1", { clubRoleMissingSince: "2026-12-01T00:00:00.000Z" })], [], ids, NOW);
    expect(plan.missing).toEqual([]);
  });

  it("clears the flag when the role comes back", () => {
    const plan = planSync([record("1", { clubRoleMissingSince: "x" })], [member("1", ["club"])], ids, NOW);
    expect(plan.returned[0]!.patch).toEqual({ clubRoleMissingSince: undefined });
  });

  it("leaves graduated and quit trainees alone — that was a coach's call", () => {
    const plan = planSync(
      [record("1", { status: "quit" }), record("2", { status: "graduated" })],
      [member("2", ["hearts", "spades"])],
      ids,
      NOW,
    );
    expect([...plan.missing, ...plan.graduated, ...plan.returned, ...plan.renamed]).toEqual([]);
  });

  it("only ever writes its own fields", () => {
    const plan = planSync(
      [record("1"), record("2"), record("3", { clubRoleMissingSince: "x" }), record("4")],
      [member("1", ["hearts", "spades"]), member("3", ["club"]), member("4", ["club"], { nick: "New name" })],
      ids,
      NOW,
    );
    const allowed = new Set(["name", "status", "graduatedBecause", "clubRoleMissingSince"]);
    for (const change of [...plan.graduated, ...plan.missing, ...plan.returned, ...plan.renamed]) {
      for (const key of Object.keys(change.patch)) expect(allowed.has(key)).toBe(true);
    }
    expect(plan.renamed[0]!.patch).toEqual({ name: "New name" });
  });

  it("without Hearts and Spades roles configured, nobody graduates automatically", () => {
    const plan = planSync([record("1")], [member("1", ["club", "hearts", "spades"])], { ...ids, hearts: null }, NOW);
    expect(plan.graduated).toEqual([]);
  });
});

describe("a coach's edit", () => {
  it("returns only what changes", () => {
    expect(applyEdit(record("1"), { cyclesCompleted: 4 })).toEqual({ ok: true, patch: { cyclesCompleted: 4 } });
  });

  it("refuses more excused skips than skips, counting the edit itself", () => {
    expect(applyEdit(record("1"), { excusedSkips: 2 }).ok).toBe(false);
    expect(applyEdit(record("1"), { cyclesSkipped: 3, excusedSkips: 2 }).ok).toBe(true);
    expect(applyEdit(record("1", { cyclesSkipped: 2, excusedSkips: 2 }), { cyclesSkipped: 1 }).ok).toBe(false);
  });

  it("refuses bad dates, counts and statuses", () => {
    expect(applyEdit(record("1"), { startedOn: "2025-02-30" }).ok).toBe(false);
    expect(applyEdit(record("1"), { startedOn: "March 1" }).ok).toBe(false);
    expect(applyEdit(record("1"), { cyclesCompleted: -1 }).ok).toBe(false);
    expect(applyEdit(record("1"), { cyclesCompleted: 1.5 }).ok).toBe(false);
    expect(applyEdit(record("1"), { status: "paused" }).ok).toBe(false);
  });

  it("refuses an edit that changes nothing", () => {
    expect(applyEdit(record("1"), {}).ok).toBe(false);
  });

  it("marking graduated records it as the coach's call", () => {
    const edit = applyEdit(record("1"), { status: "graduated" });
    expect(edit.ok && edit.patch).toMatchObject({ status: "graduated", graduatedBecause: "coach" });
  });

  it("leaves the missing-role flag alone, so the morning note doesn't repeat it", () => {
    const edit = applyEdit(record("1", { clubRoleMissingSince: "x" }), { status: "active" });
    expect(edit.ok && "clubRoleMissingSince" in edit.patch).toBe(false);
    const after = { ...record("1", { clubRoleMissingSince: "x" }), ...(edit.ok ? edit.patch : {}) };
    expect(planSync([after], [member("1", [])], ids, NOW).missing).toEqual([]);
  });

  it("a graduate put back to active by a coach stays active, Hearts and Spades or not", () => {
    const graduate = record("1", { status: "graduated", graduatedBecause: "auditioned-out" });
    const edit = applyEdit(graduate, { status: "active" });
    expect(edit.ok && edit.patch.keepTraining).toBe(true);
    const after = { ...graduate, ...(edit.ok ? edit.patch : {}) } as TraineeRecord;
    expect(planSync([after], [member("1", ["club", "hearts", "spades"])], ids, NOW).graduated).toEqual([]);
  });

  it("someone a coach marks active who was never graduated is still graduated automatically later", () => {
    const edit = applyEdit(record("1"), { status: "active" });
    expect(edit.ok && edit.patch.keepTraining).toBeFalsy();
  });

  it("keeps the reason when a graduate is marked graduated again", () => {
    const edit = applyEdit(record("1", { status: "graduated", graduatedBecause: "auditioned-out" }), { status: "graduated" });
    expect(edit.ok && "graduatedBecause" in edit.patch).toBe(false);
  });
});

describe("what coaches read", () => {
  it("groups the list by status, active first", () => {
    const text = rosterText([record("2", { status: "quit", name: "b" }), record("1", { name: "a" })]);
    expect(text.indexOf("Active")).toBeLessThan(text.indexOf("Quit"));
    expect(text).toContain("**a** (<@1>) — started 2025-03-01 · 2 done · 1 skipped");
  });

  it("says when the list is empty", () => {
    expect(rosterText([])).toMatch(/empty/);
  });

  it("has nothing to say when nothing worth saying changed", () => {
    const plan = planSync([record("1")], [member("1", ["club"], { nick: "Renamed" })], ids, NOW);
    expect(syncNote(plan)).toBeNull();
  });

  it("names who was added, flagged and graduated", () => {
    const plan = planSync([record("1"), record("2")], [member("1", ["hearts", "spades"]), member("3", ["club"])], ids, NOW);
    const note = syncNote(plan)!;
    expect(note).toContain("Added to the trainee list:** user3 (<@3>)");
    expect(note).toContain("both Hearts and Spades:** user1 (<@1>)");
    expect(note).toContain("Club role** (or left the server): user2 (<@2>)");
  });
});
