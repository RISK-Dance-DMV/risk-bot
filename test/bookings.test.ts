import { describe, expect, it } from "vitest";
import {
  CHANGE_LINES_MAX,
  localToday,
  assignColours,
  changesPayload,
  costLine,
  findColumns,
  ongoingDances,
  panelCost,
  placeLabel,
  readBookingDate,
  readBookingRows,
  readTimes,
  rehearsalChanges,
  rehearsalLabel,
  rehearsalsFor,
  firstRehearsal,
  totalCost,
  wantedEvents,
  type BookingTab,
  type Rehearsal,
} from "../src/dances/bookings";

const TODAY = new Date("2026-12-21T15:00:00Z");
const HEADER = ["Paid", "Dance", "Leader", "Date", "Start Time", "End Time", "Studio & Room", "Cost", "ALL Members of the Dance (not just those who attend)"];

describe("reading the booking sheet", () => {
  it("finds the columns by header, not by position", () => {
    expect(findColumns(HEADER)).toMatchObject({ dance: 1, leader: 2, date: 3, start: 4, end: 5, studio: 6, cost: 7 });
    // The card tabs have no Paid column.
    expect(findColumns(HEADER.slice(1))).toMatchObject({ dance: 0, date: 2 });
    expect(findColumns(["Name", "Date"])).toBeNull();
  });

  it("reads dates without a year, using the weekday when there is one", () => {
    // Sep 9 2025 was a Tuesday: an old row copied into a new tab.
    expect(readBookingDate("Tuesday, September 9", TODAY)).toBe("2025-09-09");
    expect(readBookingDate("Tuesday, September 9", TODAY, [2027])).toBeNull();
    expect(readBookingDate("Saturday, 1/10", TODAY)).toBe("2026-01-10");
    // Winter 2027 includes December 2026.
    expect(readBookingDate("Mon 12/28", TODAY, [2027])).toBe("2026-12-28");
    expect(readBookingDate("12/28", TODAY, [2027])).toBe("2026-12-28");
    expect(readBookingDate("Saturday 1/9", TODAY)).toBe("2027-01-09");
    expect(readBookingDate("Friday, October 3rd", TODAY)).toBe("2025-10-03");
    // No weekday: the date nearest today.
    expect(readBookingDate("1/16", TODAY)).toBe("2027-01-16");
    // A tab named for a year rules out the years after it.
    expect(readBookingDate("6/5", TODAY, [2026])).toBe("2026-06-05");
    expect(readBookingDate("", TODAY)).toBeNull();
    expect(readBookingDate("sometime", TODAY)).toBeNull();
  });

  it("reads times with or without AM/PM", () => {
    expect(readTimes("8:00 PM", "10:00 PM")).toEqual({ start: "20:00", end: "22:00" });
    expect(readTimes("4:45:00 PM", "6:45:00 PM")).toEqual({ start: "16:45", end: "18:45" });
    expect(readTimes("7:30", "9:30")).toEqual({ start: "19:30", end: "21:30" });
    expect(readTimes("1:15", "3:45")).toEqual({ start: "13:15", end: "15:45" });
    // PM for both would end before it starts.
    expect(readTimes("10:15", "12:15")).toEqual({ start: "10:15", end: "12:15" });
    expect(readTimes("10:15 AM", "12:15 PM")).toEqual({ start: "10:15", end: "12:15" });
    expect(readTimes("11:30 PM", "1:00 AM")).toBeNull();
    expect(readTimes("soon", "9")).toBeNull();
  });

  it("keeps readable rows and skips blank or unreadable ones", () => {
    const tabs: BookingTab[] = [
      {
        tab: "Studio Bookings - Winter 2027",
        rows: [
          HEADER,
          ["Paid", "Gnarly", "Avi", "Tuesday, September 9", "8:00 PM", "10:00 PM", "DL - Studio 4", "60", ""],
          ["Requested", "Accendio", "Mimi", "Saturday, 1/10", "1:15", "3:45", "DL - Studio 3", "107.5", ""],
          ["Requested", "Accendio", "Mimi", "Saturday, 1/16", "5:00", "8:00", "DX - DX Lab 3", "$72.00", ""],
          ["", "", "", "", "", "", "", "0", ""],
          ["", "Accendio", "Mimi", "someday", "1:15", "3:45", "DL - Studio 3", "50", ""],
        ],
      },
      { tab: "Studio Costs", rows: [["DX - DX Lab 3", "DX - Perf Lab 1"], ["$24.00", "$36.00"]] },
    ];
    const { rows, problems } = readBookingRows(tabs, TODAY);
    expect(rows.map((r) => [r.dance, r.date, r.start, r.cost, r.row])).toEqual([["Accendio", "2027-01-16", "17:00", 72, 4]]);
    // Sep 9 was a Tuesday only in 2025, and Jan 10 2027 is a Sunday: pointed out, not guessed.
    expect(problems).toEqual([
      { tab: "Studio Bookings - Winter 2027", row: 2, dance: "Gnarly", what: "date" },
      { tab: "Studio Bookings - Winter 2027", row: 3, dance: "Accendio", what: "date" },
      { tab: "Studio Bookings - Winter 2027", row: 6, dance: "Accendio", what: "date" },
    ]);
  });
});

describe("places and labels", () => {
  it("spells out the studio", () => {
    expect(placeLabel("DL - Studio 4")).toBe("Dance Loft Studio 4");
    expect(placeLabel("DX - DX Lab 3")).toBe("Dance Exchange DX Lab 3");
    expect(placeLabel("Someone's garage")).toBe("Someone's garage");
    expect(rehearsalLabel({ date: "2027-01-17", start: "14:00", end: "16:30", studio: "DL - Studio 4" })).toBe("Sun Jan 17 2-4:30pm Dance Loft Studio 4");
    expect(rehearsalLabel({ date: "2027-01-17", start: "10:15", end: "12:15", studio: "DL - Studio 4" })).toBe("Sun Jan 17 10:15am-12:15pm Dance Loft Studio 4");
  });
});

describe("the calendar", () => {
  const row = (dance: string, date: string, studio = "DL - Studio 4") => ({ tab: "t", row: 2, dance, leader: "Mia", date, start: "19:00", end: "21:00", studio, cost: 50 });

  it("gives each ongoing dance a colour no other ongoing dance has, and keeps it", () => {
    let c = assignColours({}, ["genie", "loco"]);
    expect(c).toEqual({ genie: "1", loco: "2" });
    // Genie is over; Loco keeps 2; a new dance takes the free 1.
    c = assignColours(c, ["loco", "touch"]);
    expect(c).toEqual({ loco: "2", touch: "1" });
    // A dance that's over keeps its colour while its events are still shown.
    expect(assignColours({ loco: "2", touch: "1" }, ["touch"], ["loco", "touch"])).toEqual({ loco: "2", touch: "1" });
    // Over 11 at once, colours repeat.
    const many = Array.from({ length: 13 }, (_, i) => `d${i}`);
    const all = assignColours({}, many);
    expect(new Set(Object.values(all)).size).toBe(11);
  });

  it("ongoing means a row today or later, in order of the next rehearsal", () => {
    expect(ongoingDances([row("Loco", "2027-02-01"), row("Genie", "2027-01-05"), row("Old", "2026-10-01")], TODAY)).toEqual(["genie", "loco"]);
  });

  it("one event per row from 3 months back, titled with the dance and venue, test dances marked", () => {
    const rows = [row("Genie", "2027-01-05"), row("Genie", "2027-01-05"), row("test-Spin", "2027-01-06", "DX - DX Lab 3"), row("Ancient", "2026-08-01")];
    const events = wantedEvents(rows, { genie: "3", testspin: "4" }, [], TODAY);
    expect(events.map((e) => e.title)).toEqual(["Genie rehearsal · Dance Loft", "Genie rehearsal · Dance Loft", "test-Spin rehearsal · Dance Exchange (test)"]);
    expect(new Set(events.map((e) => e.key)).size).toBe(3);
    expect(events[0]).toMatchObject({ location: "Dance Loft, Studio 4", colorId: "3", date: "2027-01-05", start: "19:00", end: "21:00" });
    // A bot dance marked test is a test even without the prefix.
    expect(wantedEvents([row("Genie", "2027-01-05")], {}, [{ name: "Genie", test: true }], TODAY)[0]!.title).toContain("(test)");
  });
});

describe("one dance's rehearsals and cost", () => {
  const rows = [
    { tab: "a", row: 2, dance: "Genie", leader: "", date: "2027-01-10", start: "19:00", end: "21:00", studio: "DL - Studio 4", cost: 60 },
    { tab: "a", row: 3, dance: "genie", leader: "", date: "2027-01-03", start: "19:00", end: "21:00", studio: "DX - DX Lab 3", cost: 48.5 },
    // The same name a season ago is another dance.
    { tab: "b", row: 2, dance: "Genie", leader: "", date: "2026-03-01", start: "19:00", end: "21:00", studio: "DL - Studio 4", cost: 90 },
    { tab: "a", row: 4, dance: "Loco", leader: "", date: "2027-01-10", start: "19:00", end: "21:00", studio: "DL - Studio 4", cost: 60 },
  ];

  it("matches the Dance column by name, sorted by date", () => {
    const r = rehearsalsFor({ name: "Genie", startsOn: "2027-01-05" }, rows);
    expect(r.map((x) => x.date)).toEqual(["2027-01-03", "2027-01-10"]);
    expect(totalCost(r)).toBe(108.5);
  });

  it("the panel's cost line, with ⚠ only when over", () => {
    expect(costLine(230, 200, 25)).toBe("💸 Studios booked so far (from the booking sheet): **$230** · Deposits cover: **$200** ($25 × 8 paying dancers) · ⚠ $30 over");
    expect(costLine(108.5, 200, 25)).toBe("💸 Studios booked so far (from the booking sheet): **$108.50** · Deposits cover: **$200** ($25 × 8 paying dancers)");
    expect(costLine(60, 0, 0)).toBe("💸 Studios booked so far (from the booking sheet): **$60** · no deposits for this dance");
    const snap = { danceId: "x", rehearsals: [], cost: 230, readAt: "" };
    // $0 payers don't count toward what the deposits cover.
    expect(panelCost({ deposit: 25, castSize: 8 }, { final: ["1", "2", "3"], pays: { "3": 0 } }, snap)).toEqual({ line: "💸 Studios booked so far (from the booking sheet): **$230** · Deposits cover: **$50** ($25 × 2 paying dancers) · ⚠ $180 over" });
    expect(panelCost({ deposit: 25, castSize: 8 }, null, snap)).toEqual({ line: "💸 Studios booked so far (from the booking sheet): **$230** · Deposits cover: **$200** ($25 × 8 paying dancers) · ⚠ $30 over" });
    const bad = panelCost({ deposit: 25, castSize: 8 }, null, { ...snap, unreadable: ["Winter 2027 row 7 (date)"] });
    expect(bad?.warning).toContain("couldn't read the date or time in booking sheet Winter 2027 row 7 (date)");
    expect(panelCost({ deposit: 25 }, null, null)).toBeUndefined();
  });
});

describe("rehearsal changes", () => {
  const r = (date: string, start = "19:00", studio = "DL - Studio 4", cost = 60): Rehearsal => ({
    date,
    start,
    end: `${String(Number(start.slice(0, 2)) + 2).padStart(2, "0")}${start.slice(2)}`,
    studio,
    cost,
  });

  it("a move, a new one and a cancelled one", () => {
    const before = [r("2027-01-10"), r("2027-01-17"), r("2027-01-24")];
    const after = [r("2027-01-10"), r("2027-01-18", "13:00", "DX - DX Lab 3")];
    const c = rehearsalChanges(before, after, TODAY);
    expect(c.moved).toEqual([[r("2027-01-17"), r("2027-01-18", "13:00", "DX - DX Lab 3")]]);
    expect(c.cancelled).toEqual([r("2027-01-24")]);
    expect(c.added).toEqual([]);
    const added = rehearsalChanges(before, [...before, r("2027-02-01")], TODAY);
    expect(added.added).toEqual([r("2027-02-01")]);
  });

  it("past rehearsals and price edits aren't news", () => {
    const c = rehearsalChanges([r("2026-12-01"), r("2027-01-10")], [r("2027-01-10", "19:00", "DL - Studio 4", 99)], TODAY);
    expect(c).toEqual({ moved: [], added: [], cancelled: [] });
  });

  it("the post tags the role once locked, the dancers before, nobody on a test dance", () => {
    const c = rehearsalChanges([r("2027-01-17", "14:00")], [r("2027-01-18", "13:00", "DX - DX Lab 3")], TODAY);
    const locked = changesPayload({ name: "Genie", test: false }, c, { roleId: "77", userIds: [] });
    expect(locked.content).toContain("<@&77>");
    expect(locked.content).toContain("Rehearsal moved: Sun Jan 17 2-4pm Dance Loft Studio 4 → **Mon Jan 18 1-3pm Dance Exchange DX Lab 3**");
    expect(locked.allowed_mentions).toEqual({ parse: [], roles: ["77"] });
    const before = changesPayload({ name: "Genie", test: false }, c, { userIds: ["1", "2"] });
    expect(before.allowed_mentions).toEqual({ parse: [], users: ["1", "2"] });
    expect(changesPayload({ name: "Genie", test: true }, c, { userIds: ["1"] }).allowed_mentions).toEqual({ parse: [] });
  });
});

describe("today, and long posts", () => {
  it("today is the crew's date, not UTC's", () => {
    expect(localToday(new Date("2027-01-10T02:00:00Z"), "America/New_York").toISOString().slice(0, 10)).toBe("2027-01-09");
  });

  it("a post with many changes stays short", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ date: `2027-02-${String(i % 28 + 1).padStart(2, "0")}`, start: "19:00", end: "21:00", studio: "DL - Studio 4", cost: 1 }));
    const p = changesPayload({ name: "Genie", test: false }, { moved: [], added: many, cancelled: [] }, { userIds: Array.from({ length: 20 }, (_, i) => `1000000000000000${i}`) });
    expect(p.content!.split("\n").filter((l) => l.startsWith("•"))).toHaveLength(CHANGE_LINES_MAX);
    expect(p.content).toContain("…and 19 more changes");
    expect(p.content!.length).toBeLessThan(2000);
  });

  it("renaming a studio's spelling isn't a move", () => {
    const a = { date: "2027-02-01", start: "19:00", end: "21:00", studio: "DL - Studio 4", cost: 1 };
    expect(rehearsalChanges([a], [{ ...a, studio: "DL-Studio 4" }], TODAY)).toEqual({ moved: [], added: [], cancelled: [] });
  });
});

describe("review fixes", () => {
  it("an old season's tab reads as that season", () => {
    expect(readBookingDate("1/16", TODAY, [2024])).toBe("2024-01-16");
    expect(readBookingDate("Fri 6/5", TODAY, [2026])).toBe("2026-06-05");
    // A tab named for one year runs into the next January.
    expect(readBookingDate("Sun 1/3", TODAY, [2026])).toBe("2027-01-03");
  });

  it("a tab with Dance and Date but no readable times is reported, not skipped", () => {
    const r = readBookingRows([{ tab: "Winter 2027", rows: [["Dance", "Date", "Time"], ["Genie", "1/16", "7pm"]] }], TODAY);
    expect(r.badTabs).toEqual(["Winter 2027"]);
  });

  it("DL Studio 4 without the dash is the same place", () => {
    expect(placeLabel("DL Studio 4")).toBe("Dance Loft Studio 4");
  });
});

describe("the Where column for free spaces", () => {
  const TODAY_W = new Date("2027-01-01T12:00:00Z");
  const tab = (header: string[], rows: string[][]) => [{ tab: "Studio Bookings - Winter 2027", rows: [header, ...rows] }];
  const H = ["Paid", "Dance", "Leader", "Date", "Start Time", "End Time", "Studio & Room", "Where (free space)", "Cost"];

  it("shows the place in the calendar title and location; blank falls back to the studio", () => {
    const { rows } = readBookingRows(
      tab(H, [
        ["N/A", "IRIS", "Aneesa", "Wednesday, 1/6", "7:00 PM", "9:30 PM", "Free space", "Katzen", "0"],
        ["N/A", "IRIS", "Aneesa", "Thursday, 1/14", "6:30 PM", "8:30 PM", "Free space", "", "0"],
        ["N/A", "Accendio", "Mimi", "Sunday, 1/10", "1:15 PM", "3:45 PM", "DL - Studio 3", "", "97.5"],
      ]),
      TODAY_W,
    );
    expect(rows[0]!.place).toBe("Katzen");
    expect(rows[2]!.cost).toBe(97.5);
    const events = wantedEvents(rows, {}, [], TODAY_W);
    expect(events.map((e) => e.title)).toEqual(["IRIS rehearsal · Katzen", "IRIS rehearsal · Free space", "Accendio rehearsal · Dance Loft"]);
    expect(events[0]!.location).toBe("Katzen");
    expect(events[2]!.location).toBe("Dance Loft, Studio 3");
  });

  it("keeps the event key whether or not Where is filled in, so filling it renames the event", () => {
    const before = readBookingRows(tab(H.filter((h) => !h.startsWith("Where")), [["", "IRIS", "", "1/6", "7:00 PM", "9:30 PM", "Free space", "0"]]), TODAY_W).rows;
    const after = readBookingRows(tab(H, [["", "IRIS", "", "1/6", "7:00 PM", "9:30 PM", "Free space", "", "0"]]), TODAY_W).rows;
    const filled = readBookingRows(tab(H, [["", "IRIS", "", "1/6", "7:00 PM", "9:30 PM", "Free space", "Katzen", "0"]]), TODAY_W).rows;
    const key = (r: typeof before) => wantedEvents(r, {}, [], TODAY_W)[0]!.key;
    expect(key(after)).toBe(key(before));
    expect(key(filled)).toBe(key(before));
  });
});

describe("the Type column: Rehearsal or Filming", () => {
  const TODAY_T = new Date("2027-01-01T12:00:00Z");
  const H = ["Paid", "Dance", "Type", "Leader", "Date", "Start Time", "End Time", "Studio & Room", "Where (free space)", "Cost"];
  const read = (header: string[], rows: string[][]) => readBookingRows([{ tab: "Studio Bookings - Winter 2027", rows: [header, ...rows] }], TODAY_T).rows;

  it("Filming names the event; Rehearsal, blank or no column is a rehearsal; the key doesn't change", () => {
    const rows = read(H, [
      ["", "IRIS", "Filming", "", "1/24", "2:00 PM", "4:00 PM", "Free space", "Katzen", "0"],
      ["", "IRIS", "Rehearsal", "", "1/6", "7:00 PM", "9:30 PM", "Free space", "Katzen", "0"],
      ["", "IRIS", "", "", "1/7", "7:00 PM", "9:30 PM", "DL - Studio 4", "", "65"],
    ]);
    expect(rows.map((r) => !!r.filming)).toEqual([true, false, false]);
    const events = wantedEvents(rows, {}, [], TODAY_T);
    expect(events.map((e) => e.title)).toEqual(["IRIS filming · Katzen", "IRIS rehearsal · Katzen", "IRIS rehearsal · Dance Loft"]);
    const old = read(H.filter((h) => h !== "Type"), [["", "IRIS", "", "1/24", "2:00 PM", "4:00 PM", "Free space", "Katzen", "0"]]);
    expect(old[0]!.filming).toBeUndefined();
    expect(wantedEvents(old, {}, [], TODAY_T)[0]!.key).toBe(events[0]!.key);
  });

  it("a filming's cost counts; it's labelled; it doesn't start rehearsals unless it's all there is", () => {
    const rows = read(H, [
      ["", "IRIS", "Filming", "", "1/2", "2:00 PM", "4:00 PM", "DL - Studio 4", "", "65"],
      ["", "IRIS", "", "", "1/6", "7:00 PM", "9:00 PM", "DL - Studio 4", "", "65"],
    ]);
    const rehearsals = rehearsalsFor({ name: "IRIS", startsOn: "2027-01-01" }, rows);
    expect(totalCost(rehearsals)).toBe(130);
    expect(rehearsals[0]!.filming).toBe(true);
    expect("filming" in rehearsals[1]!).toBe(false);
    expect(rehearsalLabel(rehearsals[0]!)).toBe("Sat Jan 2 2-4pm filming Dance Loft Studio 4");
    const snap = (r: typeof rehearsals) => ({ danceId: "x", rehearsals: r, cost: 0, readAt: "" });
    expect(firstRehearsal(snap(rehearsals))).toBe("2027-01-06");
    expect(firstRehearsal(snap(rehearsals.slice(0, 1)))).toBe("2027-01-02");
    // A snapshot saved before the column reads the same as a blank row now.
    expect(JSON.stringify(rehearsals[1])).toBe(JSON.stringify({ date: "2027-01-06", start: "19:00", end: "21:00", studio: "DL - Studio 4", cost: 65 }));
    const post = changesPayload({ name: "IRIS", test: false }, { moved: [], added: [rehearsals[0]!], cancelled: [] }, { userIds: [] });
    expect(post.content).toContain("• New filming: **Sat Jan 2 2-4pm filming Dance Loft Studio 4**");
  });
});

