/**
 * The booking sheet looking after itself: season tabs and hiding old ones,
 * and the morning run against a pretend sheet.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkinDue,
  checkinText,
  checkinWhen,
  newTabsWanted,
  ownerOf,
  paidStatus,
  rowsOf,
  statusWrites,
  nextSeason,
  seasonEnd,
  seasonOfTab,
  seasonOn,
  seasonTabName,
  tabsToHide,
} from "../src/dances/bookingSheet";
import type { BookingTab } from "../src/dances/bookings";

const HEADER = ["Paid", "Dance", "Leader", "Date", "Start Time", "End Time", "Studio & Room", "Cost", "ALL Members"];

/** The real sheet's tab names, Dec 2026. */
const REAL_TABS = [
  "Studio Bookings - Winter 2027",
  "Studio Bookings - Summer 2026",
  "Studio Bookings - Winter-Spring 2026",
  "Studio Bookings - Summer-Fall 2025",
  "Studio Bookings - Alina's Card",
  "Studio Bookings - LLC Card",
];

describe("seasons", () => {
  it("reads the real tab names", () => {
    expect(REAL_TABS.map(seasonOfTab)).toEqual([
      { year: 2027, half: 1 },
      { year: 2026, half: 2 },
      { year: 2026, half: 1 },
      { year: 2025, half: 2 },
      null,
      null,
    ]);
  });

  it("won't guess from a name with two years or both halves", () => {
    expect(seasonOfTab("Fall 2025 - Winter 2026")).toBeNull();
    expect(seasonOfTab("Winter-Summer 2026")).toBeNull();
    expect(seasonOfTab("Bookings 2026")).toBeNull();
  });

  it("splits the year January to June and July to December", () => {
    expect(seasonOn("2027-06-30")).toEqual({ year: 2027, half: 1 });
    expect(seasonOn("2027-07-01")).toEqual({ year: 2027, half: 2 });
    expect(nextSeason({ year: 2027, half: 2 })).toEqual({ year: 2028, half: 1 });
    expect(seasonEnd({ year: 2027, half: 1 })).toBe("2027-06-30");
    expect(seasonTabName({ year: 2027, half: 2 })).toBe("Studio Bookings - Summer 2027");
  });
});

describe("new season tab", () => {
  const booking = REAL_TABS.slice(0, 6);

  it("makes nothing today: this season and the next both have tabs", () => {
    expect(newTabsWanted(booking, "2026-12-22")).toEqual([]);
  });

  it("makes the next season's a week before it starts, copying the newest", () => {
    expect(newTabsWanted(booking, "2027-06-23")).toEqual([]);
    expect(newTabsWanted(booking, "2027-06-24")).toEqual([{ name: "Studio Bookings - Summer 2027", copyFrom: "Studio Bookings - Winter 2027" }]);
  });

  it("catches up if the week was missed", () => {
    expect(newTabsWanted(booking, "2027-08-10")).toEqual([{ name: "Studio Bookings - Summer 2027", copyFrom: "Studio Bookings - Winter 2027" }]);
  });

  it("once made, doesn't make it again", () => {
    expect(newTabsWanted([...booking, "Studio Bookings - Summer 2027"], "2027-06-25")).toEqual([]);
  });

  it("makes both when the sheet is far behind", () => {
    expect(newTabsWanted(["Studio Bookings - Summer 2026"], "2027-06-28").map((t) => t.name)).toEqual([
      "Studio Bookings - Winter 2027",
      "Studio Bookings - Summer 2027",
    ]);
  });

  it("with no season tab to copy, makes nothing", () => {
    expect(newTabsWanted(["Studio Bookings - LLC Card"], "2027-06-28")).toEqual([]);
  });
});

describe("hiding old season tabs", () => {
  const tab = (name: string, statuses: string[]): BookingTab => ({
    tab: name,
    rows: [HEADER, ...statuses.map((s, i) => [s, `Dance ${i}`, "Avi", "Friday, 6/5", "7:00 PM", "9:00 PM", "DL - Studio 4", "60", ""]), ["", "", "", "", "", "", "", "0", ""]],
  });

  it("hides an ended season where every booking is Paid, Settled or Free", () => {
    const tabs = [tab("Studio Bookings - Summer-Fall 2025", ["Paid", "paid ", "Settled", "Free"])];
    expect(tabsToHide(tabs, "2026-01-02")).toEqual(["Studio Bookings - Summer-Fall 2025"]);
  });

  it("keeps it while anything is Requested, N/A or blank", () => {
    for (const left of ["Requested", "N/A", "", "Covered", "Short"]) {
      expect(tabsToHide([tab("Studio Bookings - Summer-Fall 2025", ["Paid", left])], "2026-01-02")).toEqual([]);
    }
  });

  it("keeps a season that isn't over", () => {
    expect(tabsToHide([tab("Studio Bookings - Summer 2026", ["Paid"])], "2026-12-31")).toEqual([]);
    expect(tabsToHide([tab("Studio Bookings - Summer 2026", ["Paid"])], "2027-01-01")).toEqual(["Studio Bookings - Summer 2026"]);
  });

  it("leaves tabs with no season or no Paid column, and ones hidden before", () => {
    const noPaid: BookingTab = { tab: "Studio Bookings - Summer-Fall 2025", rows: [HEADER.slice(1), ["Gnarly", "Avi", "Tuesday, September 9", "8:00 PM", "10:00 PM", "DL - Studio 4", "60", ""]] };
    expect(tabsToHide([noPaid], "2026-01-02")).toEqual([]);
    expect(tabsToHide([tab("Studio Bookings - LLC Card", ["Paid"])], "2030-01-01")).toEqual([]);
    expect(tabsToHide([tab("Studio Bookings - Summer-Fall 2025", ["Paid"])], "2026-01-02", ["Studio Bookings - Summer-Fall 2025"])).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* The Paid column                                                             */
/* -------------------------------------------------------------------------- */

describe("Paid status", () => {
  it("is Settled once settled, else Covered or Short by the money", () => {
    expect(paidStatus({ inCents: 10000, costCents: 9000, settled: false })).toBe("Covered");
    expect(paidStatus({ inCents: 9000, costCents: 9000, settled: false })).toBe("Covered");
    expect(paidStatus({ inCents: 8999, costCents: 9000, settled: false })).toBe("Short");
    expect(paidStatus({ inCents: 0, costCents: 9000, settled: true })).toBe("Settled");
  });

  const row = (paid: string, dance: string, date: string) => [paid, dance, "Lianna", date, "3:00 PM", "5:00 PM", "DL - Studio 4", "39", ""];
  const today = new Date("2027-01-05T12:00:00Z");
  const loco = { name: "Loco", startsOn: "2027-01-01", status: "Covered" as const };

  it("fills empty cells and its own words, never a hand-set value", () => {
    const t: BookingTab = {
      tab: "Studio Bookings - Winter 2027",
      rows: [HEADER, row("", "Loco", "Sunday, 1/10"), row("Short", "LOCO", "1/17/2027"), row("Requested", "Loco", "1/24"), row("Paid", "Loco", "1/31"), row("Covered", "Loco", "2/7"), row("Free", "Loco", "2/14"), row("", "Gnarly", "2/7")],
    };
    expect(statusWrites([t], [loco], today)).toEqual([
      { tab: t.tab, row: 2, dance: "Loco", date: "Sunday, 1/10", status: "Covered" },
      { tab: t.tab, row: 3, dance: "LOCO", date: "1/17/2027", status: "Covered" },
    ]);
  });

  it("leaves rows from before the dance, rows two dances could claim, and tabs without Paid", () => {
    const t: BookingTab = { tab: "Studio Bookings - Summer 2026", rows: [HEADER, row("", "Loco", "9/9/2026")] };
    expect(statusWrites([t], [loco], today)).toEqual([]);
    const now: BookingTab = { tab: "Studio Bookings - Winter 2027", rows: [HEADER, row("", "Loco", "1/10/2027")] };
    expect(statusWrites([now], [loco, { name: "loco", startsOn: "2027-01-01", status: "Short" }], today)).toEqual([]);
    const noPaid: BookingTab = { tab: "Studio Bookings - Winter 2027", rows: [HEADER.slice(1), row("", "Loco", "1/10/2027").slice(1)] };
    expect(statusWrites([noPaid], [loco], today)).toEqual([]);
  });
});

describe("which dance a row belongs to", () => {
  const old = { name: "Loco", startsOn: "2027-01-01", until: "2027-03-08" };
  const fresh = { name: "Loco", startsOn: "2027-09-01" };

  it("is the newest dance of that name, and never a finished one after it ended", () => {
    expect(ownerOf([old, fresh], "2027-01-10")).toBe(old);
    expect(ownerOf([old, fresh], "2027-03-08")).toBe(old);
    // After the old one finished, before the new one: nobody's (a hand-booked Loco).
    expect(ownerOf([old, fresh], "2027-06-01")).toBeNull();
    expect(ownerOf([old, fresh], "2027-08-15")).toBe(fresh);
    // An old dance never finished doesn't take the new one's rows.
    expect(ownerOf([{ name: "Loco", startsOn: "2027-01-01" }, fresh], "2027-09-10")).toBe(fresh);
  });

  it("gives a finished dance's Settled only to its own rows", () => {
    const t: BookingTab = {
      tab: "Studio Bookings - Summer 2027",
      rows: [HEADER, ["", "Loco", "Lianna", "7/10/2027", "3:00 PM", "5:00 PM", "DL - Studio 4", "39", ""]],
    };
    expect(statusWrites([t], [{ ...old, status: "Settled" }], new Date("2027-07-01T12:00:00Z"))).toEqual([]);
  });

  it("adds up only the dance's own rows", () => {
    const rows = [{ dance: "Loco", date: "2027-01-10" }, { dance: "loco", date: "2027-09-05" }, { dance: "Gnarly", date: "2027-01-10" }];
    expect(rowsOf(old, [old, fresh], rows)).toEqual([rows[0]]);
    expect(rowsOf(fresh, [old, fresh], rows)).toEqual([rows[1]]);
  });
});

describe("Dance Loft check-in", () => {
  const r = (date: string, studio: string, start = "15:00") => ({ date, start, end: "17:30", studio, cost: 39 });

  it("is due from 3 days before the first Dance Loft rehearsal until it happens", () => {
    const list = [r("2027-01-08", "DX Lab 3"), r("2027-01-12", "DL - Studio 3"), r("2027-01-20", "DL Studio 4")];
    expect(checkinDue(list, "2027-01-08")).toBeNull();
    expect(checkinDue(list, "2027-01-09")).toEqual(list[1]);
    expect(checkinDue(list, "2027-01-12")).toEqual(list[1]);
    // Once the first has passed it isn't sent for a later one (the flow sends once per dance).
    expect(checkinDue(list, "2027-01-13")).toBeNull();
    expect(checkinDue([r("2027-01-12", "Free space")], "2027-01-10")).toBeNull();
  });

  it("names the day and time, and carries the check-in link", () => {
    const when = checkinWhen(r("2027-01-16", "DL - Studio 3", "13:00"));
    expect(when).toBe("Sat Jan 16 1-5:30pm");
    const text = checkinText("Loco", when);
    expect(text).toContain("Our practice on Sat Jan 16 1-5:30pm is at Dance Loft on 14");
    expect(text).toContain("https://app.amilia.com/store/en/danceloft14/shop/programs/135968");
  });
});

/* -------------------------------------------------------------------------- */
/* The morning run                                                             */
/* -------------------------------------------------------------------------- */

type Write = { tab: string; row: number; dance: string; date: string; status: string };
const fake = vi.hoisted(() => ({
  tabs: [] as { tab: string; rows: string[][] }[],
  calls: [] as { newTabs: { name: string; copyFrom: string }[]; hide: string[]; statuses: Write[] }[],
  dms: [] as { to: string; content: string }[],
  posts: [] as { channel: string; content: string }[],
  dmFails: new Set<string>(),
  dances: [] as Record<string, unknown>[],
  casts: {} as Record<string, Record<string, unknown>>,
  signups: {} as Record<string, unknown[]>,
  settlements: {} as Record<string, unknown>,
  choices: {} as Record<string, unknown>,
}));

vi.mock("../src/appsScript", () => ({
  readBookings: vi.fn(async () => ({ tabs: fake.tabs })),
  tidyBookingSheet: vi.fn(async (_e: unknown, p: { newTabs: { name: string; copyFrom: string }[]; hide: string[]; statuses: Write[] }) => {
    fake.calls.push({ newTabs: p.newTabs, hide: p.hide, statuses: p.statuses ?? [] });
    return { created: p.newTabs.map((t) => t.name), hidden: p.hide, statuses: (p.statuses ?? []).map((w) => `${w.dance} row ${w.row}: ${w.status}`), notes: [] };
  }),
}));

vi.mock("../src/discord/rest", () => ({
  sendDirectMessage: vi.fn(async (_e: unknown, to: string, p: { content: string }) => {
    if (fake.dmFails.has(to)) return false;
    fake.dms.push({ to, content: p.content });
    return true;
  }),
  postMessage: vi.fn(async (_e: unknown, channel: string, p: { content: string }) => {
    fake.posts.push({ channel, content: p.content });
    return { id: "m1" };
  }),
}));

vi.mock("../src/dances/danceFlow", async (orig) => ({
  ...(await orig<typeof import("../src/dances/danceFlow")>()),
  listDances: vi.fn(async () => fake.dances),
  getCast: vi.fn(async (_e: unknown, id: string) => fake.casts[id] ?? null),
  listSignups: vi.fn(async (_e: unknown, id: string) => fake.signups[id] ?? []),
}));

vi.mock("../src/dances/moneyFlow", () => ({
  creditUsed: vi.fn(async () => 0),
  getSettlement: vi.fn(async (_e: unknown, id: string, kind: string) => fake.settlements[`${id}:${kind}`] ?? null),
  getChoice: vi.fn(async (_e: unknown, id: string, kind: string, user: string) => fake.choices[`${id}:${kind}:${user}`] ?? null),
}));

const { runBookingSheetMorning } = await import("../src/dances/bookingSheetFlow");
import type { Env } from "../src/env";

function makeEnv(flags: Record<string, string> = { "config:features.booking_sheet_auto": "true" }) {
  const store = new Map<string, string>([["config:dances.booking_url", "https://docs.google.com/spreadsheets/d/abc/edit"], ...Object.entries(flags)]);
  return {
    store,
    KV: {
      get: async (k: string, t?: unknown) => {
        const raw = store.get(k);
        if (raw === undefined) return null;
        return t === "json" ? JSON.parse(raw) : raw;
      },
      put: async (k: string, v: string) => void store.set(k, v),
      delete: async (k: string) => void store.delete(k),
      list: async ({ prefix }: { prefix: string }) => ({ keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
    },
  } as unknown as Env & { store: Map<string, string> };
}

const sheetTab = (name: string, status: string): BookingTab => ({ tab: name, rows: [HEADER, [status, "Loco", "Lianna", "Saturday, 1/10", "3:00 PM", "5:00 PM", "DL - Studio 4", "60", ""]] });
const empty = { statuses: [], checkins: [] };

describe("morning run", () => {
  beforeEach(() => {
    fake.tabs = [sheetTab("Studio Bookings - Winter 2027", "Requested"), sheetTab("Studio Bookings - Summer-Fall 2025", "Paid")];
    fake.calls = [];
    fake.posts = [];
    fake.dms = [];
    fake.dmFails = new Set();
    fake.dances = [];
    fake.casts = {};
    fake.signups = {};
    fake.settlements = {};
    fake.choices = {};
  });

  it("does nothing while switched off", async () => {
    expect(await runBookingSheetMorning(makeEnv({}), new Date("2027-06-25T15:00:00Z"))).toEqual({ skipped: "switched off" });
    expect(fake.calls).toEqual([]);
  });

  it("makes the new tab and hides the paid-up old one once", async () => {
    const env = makeEnv();
    const first = await runBookingSheetMorning(env, new Date("2027-06-25T15:00:00Z"));
    expect(first).toEqual({ created: ["Studio Bookings - Summer 2027"], hidden: ["Studio Bookings - Summer-Fall 2025"], ...empty });
    expect(fake.calls[0]!.newTabs).toEqual([{ name: "Studio Bookings - Summer 2027", copyFrom: "Studio Bookings - Winter 2027" }]);

    // Next morning the new tab is there, and the old one was hidden before: nothing to do,
    // even if someone showed it again.
    fake.tabs.push(sheetTab("Studio Bookings - Summer 2027", ""));
    expect(await runBookingSheetMorning(env, new Date("2027-06-26T15:00:00Z"))).toEqual({ created: [], hidden: [], ...empty });
    expect(fake.calls).toHaveLength(1);
  });

  it("uses the crew's day, not UTC's", async () => {
    // 11pm on June 23 in New York is June 24 in UTC: still more than a week out.
    const env = makeEnv({ "config:features.booking_sheet_auto": "true", "config:timezone": "America/New_York" });
    fake.tabs = [sheetTab("Studio Bookings - Winter 2027", "")];
    expect(await runBookingSheetMorning(env, new Date("2027-06-24T03:00:00Z"))).toEqual({ created: [], hidden: [], ...empty });
  });

  const loco = { id: "loco-1", name: "Loco", test: false, leaderId: "L1", coLeaderIds: ["L2"], startsOn: "2027-01-02", deposit: 30, stage: "signups", threadId: "T1" };
  const signup = (userId: string, receipt: boolean) => ({ signup: { danceId: "loco-1", userId, name: userId, signedUpAt: "2026-12-01" }, ...(receipt ? { receipt: { danceId: "loco-1", userId, by: "D", at: "x" } } : {}) });
  const winter = (paid: string) => ({ tab: "Studio Bookings - Winter 2027", rows: [HEADER, [paid, "Loco", "Lianna", "Sunday, 1/10", "3:00 PM", "5:00 PM", "DL - Studio 4", "60", ""]] });

  it("fills Paid with Covered or Short from the confirmed deposits, not over a hand-set value", async () => {
    const env = makeEnv({ "config:features.booking_sheet_paid": "true" });
    fake.dances = [loco, { ...loco, id: "t-1", name: "test-Loco", test: true }];
    fake.tabs = [winter("")];
    fake.signups["loco-1"] = [signup("a", true), signup("b", false)];
    const res = await runBookingSheetMorning(env, new Date("2027-01-05T15:00:00Z"));
    // $30 confirmed against $60 booked.
    expect(fake.calls[0]!.statuses).toEqual([{ tab: "Studio Bookings - Winter 2027", row: 2, dance: "Loco", date: "Sunday, 1/10", status: "Short" }]);
    expect(res).toMatchObject({ statuses: ["Loco row 2: Short"] });

    fake.calls = [];
    fake.signups["loco-1"] = [signup("a", true), signup("b", true)];
    fake.tabs = [winter("Short")];
    await runBookingSheetMorning(env, new Date("2027-01-06T15:00:00Z"));
    expect(fake.calls[0]!.statuses.map((w) => w.status)).toEqual(["Covered"]);

    fake.calls = [];
    fake.tabs = [winter("Requested")];
    await runBookingSheetMorning(env, new Date("2027-01-06T15:00:00Z"));
    expect(fake.calls).toEqual([]);
  });

  it("counts only the final dancers once locked, and leaves cancelled dances", async () => {
    const env = makeEnv({ "config:features.booking_sheet_paid": "true" });
    fake.dances = [loco];
    fake.tabs = [winter("")];
    fake.signups["loco-1"] = [signup("a", true), signup("b", true)];
    fake.casts["loco-1"] = { final: ["a"], pool: ["a", "b"], locked: { by: "L1", at: "x" } };
    await runBookingSheetMorning(env, new Date("2027-01-05T15:00:00Z"));
    expect(fake.calls[0]!.statuses.map((w) => w.status)).toEqual(["Short"]);

    fake.calls = [];
    fake.casts["loco-1"] = { final: ["a", "b"], pool: ["a", "b"], cancelled: { by: "L1", at: "x" } };
    await runBookingSheetMorning(env, new Date("2027-01-05T15:00:00Z"));
    expect(fake.calls).toEqual([]);
  });

  it("says Settled only once every refund or credit is done", async () => {
    const env = makeEnv({ "config:features.booking_sheet_paid": "true" });
    fake.dances = [loco];
    fake.tabs = [winter("Covered")];
    fake.signups["loco-1"] = [signup("a", true), signup("b", true)];
    fake.casts["loco-1"] = { final: ["a", "b"], pool: ["a", "b"], locked: { by: "L1", at: "x" }, finished: { by: "L1", at: "2027-01-20T00:00:00Z" } };
    const settlement = { sent: { by: "D", at: "x", dmFailed: [] }, unconfirmed: [], rows: [{ userId: "a", leftCents: 0 }, { userId: "b", leftCents: 500 }] };
    fake.settlements["loco-1:final"] = settlement;
    const run = async () => {
      fake.calls = [];
      await runBookingSheetMorning(env, new Date("2027-01-25T15:00:00Z"));
      return fake.calls[0]?.statuses.map((w) => w.status) ?? [];
    };
    // b hasn't chosen yet.
    expect(await run()).toEqual([]);
    fake.choices["loco-1:final:b"] = { choice: "refund", at: "x", by: "b" };
    expect(await run()).toEqual([]);
    fake.choices["loco-1:final:b"] = { choice: "refund", at: "x", by: "b", sent: { by: "D", at: "y" } };
    expect(await run()).toEqual(["Settled"]);
    // Someone who owes keeps it from Settled.
    fake.settlements["loco-1:final"] = { ...settlement, rows: [...settlement.rows, { userId: "c", leftCents: -200 }] };
    expect(await run()).toEqual([]);
  });

  it("DMs the leaders the Dance Loft check-in once, 3 days ahead, and uses the thread if a DM fails", async () => {
    const env = makeEnv({ "config:features.dance_loft_checkin": "true" });
    fake.dances = [loco];
    fake.tabs = [winter("")];
    expect(await runBookingSheetMorning(env, new Date("2027-01-06T15:00:00Z"))).toMatchObject({ checkins: [] });
    fake.dmFails.add("L2");
    expect(await runBookingSheetMorning(env, new Date("2027-01-07T15:00:00Z"))).toMatchObject({ checkins: ["Loco"] });
    expect(fake.dms.map((d) => d.to)).toEqual(["L1"]);
    expect(fake.dms[0]!.content).toContain("Our practice on Sun Jan 10 3-5pm is at Dance Loft on 14");
    expect(fake.posts).toHaveLength(1);
    expect(fake.posts[0]!.channel).toBe("T1");
    expect(fake.posts[0]!.content).toMatch(/^<@L2> I couldn't DM you this\./);
    // Never twice.
    await runBookingSheetMorning(env, new Date("2027-01-08T15:00:00Z"));
    expect(fake.dms).toHaveLength(1);
    // The sheet is left alone: that part is switched off.
    expect(fake.calls).toEqual([]);
  });

  it("tells directors when the sheet refused something", async () => {
    const { tidyBookingSheet } = await import("../src/appsScript");
    vi.mocked(tidyBookingSheet).mockResolvedValueOnce({ created: ["Studio Bookings - Summer 2027"], hidden: [], notes: ['The Paid column refused "Covered".'] });
    await expect(runBookingSheetMorning(makeEnv(), new Date("2027-06-25T15:00:00Z"))).rejects.toThrow(/tidied, but: The Paid column refused/);
  });

  it("says so when the Apps Script is too old to fill the Paid column", async () => {
    const { tidyBookingSheet } = await import("../src/appsScript");
    vi.mocked(tidyBookingSheet).mockResolvedValueOnce({ created: [], hidden: [] });
    fake.dances = [loco];
    fake.tabs = [winter("")];
    await expect(runBookingSheetMorning(makeEnv({ "config:features.booking_sheet_paid": "true" }), new Date("2027-01-05T15:00:00Z"))).rejects.toThrow(/Redeploy/);
  });

  it("tells directors, and doesn't DM again, when nobody could be reached", async () => {
    const env = makeEnv({ "config:features.dance_loft_checkin": "true" });
    fake.dances = [{ ...loco, threadId: undefined }];
    fake.tabs = [winter("")];
    fake.dmFails = new Set(["L2"]);
    await expect(runBookingSheetMorning(env, new Date("2027-01-08T15:00:00Z"))).rejects.toThrow(/couldn't be DMed to <@L2>/);
    expect(fake.dms.map((d) => d.to)).toEqual(["L1"]);
    expect(await runBookingSheetMorning(env, new Date("2027-01-09T15:00:00Z"))).toMatchObject({ checkins: [] });
    expect(fake.dms).toHaveLength(1);
  });
});

describe("Dance Loft check-in for a filming", () => {
  it("says filming, and the time has no 'filming' in it", () => {
    expect(checkinWhen({ date: "2027-01-16", start: "13:00", end: "15:00", studio: "DL - Studio 3", filming: true })).toBe("Sat Jan 16 1-3pm");
    expect(checkinText("IRIS", "Sat Jan 16 1-3pm", true)).toContain("Your **IRIS** filming on Sat Jan 16 1-3pm is at Dance Loft.");
    expect(checkinText("IRIS", "Sat Jan 16 1-3pm", true)).toContain("Our filming on Sat Jan 16 1-3pm");
    expect(checkinText("IRIS", "Sat Jan 16 1-3pm")).toContain("Your **IRIS** practice on");
  });
});

