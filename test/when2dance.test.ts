import { describe, expect, it } from "vitest";
import { compare, guessTab, rangeLabels, tabMenus, withNewDates, MAX_DAYS } from "../src/dances/when2dance";

describe("when2dance rules", () => {
  it("lists a dance's dates as row 2 writes them, across months and years", () => {
    expect(rangeLabels("2026-12-30", "2027-01-02")).toEqual(["12/30", "12/31", "1/1", "1/2"]);
    expect(rangeLabels("2027-03-01", "2027-02-01")).toEqual([]);
    expect(rangeLabels("2027-01-01", "2028-01-01")).toHaveLength(MAX_DAYS);
  });

  it("guesses a tab from a server name only when one fits", () => {
    const tabs = ["Alina", "Mimi", "Anne-Marie", "Asha", "Ashna", "Day"];
    expect(guessTab("Mimi Glass", tabs)).toBe("Mimi");
    expect(guessTab("anne-marie", tabs)).toBe("Anne-Marie");
    expect(guessTab("Ash", tabs)).toBe(null); // Asha and Ashna both start with it
    expect(guessTab("Ashna P.", tabs)).toBe("Ashna");
    expect(guessTab("Dayton", ["Day"])).toBe(null); // a different name that happens to start the same
    expect(guessTab("Mimi Glass", ["Mimi G", "Mia"])).toBe("Mimi G");
    expect(guessTab("Zed", tabs)).toBe(null);
    expect(guessTab("", tabs)).toBe(null);
  });

  it("tells a change from a month rolling over", () => {
    const labels = ["1/10", "1/11"];
    const base = { at: "x", days: { "1/10": { c: 5, r: "4,5" }, "1/11": { c: 6, r: "" } } };
    expect(compare(base, { tab: "A", days: { "1/10": { c: 5, r: "4,5" }, "1/11": { c: 6, r: "" } } }, labels)).toBe("same");
    expect(compare(base, { tab: "A", days: { "1/10": { c: 5, r: "4,5" }, "1/11": { c: 6, r: "7" } } }, labels)).toBe("changed");
    expect(compare(base, { tab: "A", days: { "1/10": { c: 4, r: "4,5" } } }, labels)).toBe("moved");
    // A day scrolled off isn't a change.
    expect(compare(base, { tab: "A", days: { "1/11": { c: 6, r: "" } } }, labels)).toBe("same");
    // A day newly on the tab is noted as it is (colours carried over by a roll-over don't count)…
    expect(compare({ at: "x", days: {} }, { tab: "A", days: { "1/10": { c: 5, r: "3" } } }, labels)).toBe("grew");
    const grown = withNewDates({ at: "x", days: {} }, { tab: "A", days: { "1/10": { c: 5, r: "3" } } }, labels);
    expect(grown.days["1/10"]).toEqual({ c: 5, r: "3" });
    expect(compare(grown, { tab: "A", days: { "1/10": { c: 5, r: "3,4" } } }, labels)).toBe("changed");
    // …except on a tab made after the dance was posted, where everything counts from blank.
    expect(compare({ at: "x", days: {}, blank: true }, { tab: "A", days: { "1/10": { c: 5, r: "" } } }, labels)).toBe("same");
    expect(compare({ at: "x", days: {}, blank: true }, { tab: "A", days: { "1/10": { c: 5, r: "3" } } }, labels)).toBe("changed");
  });

  it("splits the tabs into dropdowns of 25, A to Z, at most four", () => {
    const tabs = Array.from({ length: 110 }, (_, i) => `P${String(i).padStart(3, "0")}`).reverse();
    const menus = tabMenus(tabs, (i) => `id${i}`, "P030") as { components: { options: { value: string; default?: boolean }[]; placeholder: string }[] }[];
    expect(menus).toHaveLength(4);
    expect(menus[0]!.components[0]!.options[0]!.value).toBe("P000");
    expect(menus[0]!.components[0]!.placeholder).toBe("Pick your tab (P000 to P024)");
    expect(menus[1]!.components[0]!.options.find((o) => o.value === "P030")?.default).toBe(true);
    expect(tabMenus(["A"], (i) => `id${i}`)).toHaveLength(1);
  });
});
