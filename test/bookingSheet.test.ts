/**
 * The booking sheet looking after itself: season tabs and hiding old ones,
 * and the morning run against a pretend sheet.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  newTabLine,
  newTabsWanted,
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
    expect(seasonTabName({ year: 2027, half: 2 })).toBe("Studio Bookings - Summer-Fall 2027");
  });
});

describe("new season tab", () => {
  const booking = REAL_TABS.slice(0, 6);

  it("makes nothing today: this season and the next both have tabs", () => {
    expect(newTabsWanted(booking, "2026-12-22")).toEqual([]);
  });

  it("makes the next season's a week before it starts, copying the newest", () => {
    expect(newTabsWanted(booking, "2027-06-23")).toEqual([]);
    expect(newTabsWanted(booking, "2027-06-24")).toEqual([{ name: "Studio Bookings - Summer-Fall 2027", copyFrom: "Studio Bookings - Winter 2027" }]);
  });

  it("catches up if the week was missed", () => {
    expect(newTabsWanted(booking, "2027-08-10")).toEqual([{ name: "Studio Bookings - Summer-Fall 2027", copyFrom: "Studio Bookings - Winter 2027" }]);
  });

  it("once made, doesn't make it again", () => {
    expect(newTabsWanted([...booking, "Studio Bookings - Summer-Fall 2027"], "2027-06-25")).toEqual([]);
  });

  it("makes both when the sheet is far behind", () => {
    expect(newTabsWanted(["Studio Bookings - Summer 2026"], "2027-06-28").map((t) => t.name)).toEqual([
      "Studio Bookings - Winter-Spring 2027",
      "Studio Bookings - Summer-Fall 2027",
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

  it("hides an ended season where every booking is Paid or Settled", () => {
    const tabs = [tab("Studio Bookings - Summer-Fall 2025", ["Paid", "paid ", "Settled"])];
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

it("tells leaders where the new tab is", () => {
  expect(newTabLine(["Studio Bookings - Summer-Fall 2027"], "https://sheet")).toBe(
    "New booking tab ready in the [booking sheet](https://sheet): **Studio Bookings - Summer-Fall 2027**. Log this season's studio bookings there.",
  );
});

/* -------------------------------------------------------------------------- */
/* The morning run                                                             */
/* -------------------------------------------------------------------------- */

const fake = vi.hoisted(() => ({
  tabs: [] as { tab: string; rows: string[][] }[],
  calls: [] as { newTabs: { name: string; copyFrom: string }[]; hide: string[] }[],
  posts: [] as { channel: string; content?: string }[],
}));

vi.mock("../src/appsScript", () => ({
  readBookings: vi.fn(async () => ({ tabs: fake.tabs })),
  tidyBookingSheet: vi.fn(async (_e: unknown, p: { newTabs: { name: string; copyFrom: string }[]; hide: string[] }) => {
    fake.calls.push({ newTabs: p.newTabs, hide: p.hide });
    return { created: p.newTabs.map((t) => t.name), hidden: p.hide };
  }),
}));
vi.mock("../src/discord/rest", () => ({
  postMessage: vi.fn(async (_e: unknown, channel: string, payload: { content?: string }) => {
    fake.posts.push({ channel, content: payload.content });
    return { id: "m1" };
  }),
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

describe("morning run", () => {
  beforeEach(() => {
    fake.tabs = [sheetTab("Studio Bookings - Winter 2027", "Requested"), sheetTab("Studio Bookings - Summer-Fall 2025", "Paid")];
    fake.calls = [];
    fake.posts = [];
  });

  it("does nothing while switched off", async () => {
    expect(await runBookingSheetMorning(makeEnv({}), new Date("2027-06-25T15:00:00Z"))).toEqual({ skipped: "switched off" });
    expect(fake.calls).toEqual([]);
  });

  it("makes the new tab, hides the paid-up old one once, and tells leaders", async () => {
    const env = makeEnv();
    const first = await runBookingSheetMorning(env, new Date("2027-06-25T15:00:00Z"));
    expect(first).toEqual({ created: ["Studio Bookings - Summer-Fall 2027"], hidden: ["Studio Bookings - Summer-Fall 2025"] });
    expect(fake.calls[0].newTabs).toEqual([{ name: "Studio Bookings - Summer-Fall 2027", copyFrom: "Studio Bookings - Winter 2027" }]);
    expect(fake.posts).toHaveLength(1);
    expect(fake.posts[0].content).toContain("Studio Bookings - Summer-Fall 2027");

    // Next morning the new tab is there, and the old one was hidden before: nothing to do,
    // even if someone showed it again.
    fake.tabs.push(sheetTab("Studio Bookings - Summer-Fall 2027", ""));
    expect(await runBookingSheetMorning(env, new Date("2027-06-26T15:00:00Z"))).toEqual({ created: [], hidden: [] });
    expect(fake.calls).toHaveLength(1);
    expect(fake.posts).toHaveLength(1);
  });

  it("uses the crew's day, not UTC's", async () => {
    // 11pm on June 23 in New York is June 24 in UTC: still more than a week out.
    const env = makeEnv({ "config:features.booking_sheet_auto": "true", "config:timezone": "America/New_York" });
    fake.tabs = [sheetTab("Studio Bookings - Winter 2027", "")];
    expect(await runBookingSheetMorning(env, new Date("2027-06-24T03:00:00Z"))).toEqual({ created: [], hidden: [] });
  });
});
