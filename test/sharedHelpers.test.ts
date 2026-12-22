import { describe, expect, it } from "vitest";
import { addDays } from "../src/days";
import { looseKey } from "../src/names";
import { danceKey } from "../src/dances/bookings";
import { nameKey as venmoKey, money as venmoMoney } from "../src/dances/venmo";
import { money } from "../src/dances/money";

describe("one shared version", () => {
  it("adds days across months, years and clock changes", () => {
    expect(addDays("2027-01-31", 1)).toBe("2027-02-01");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-03-14", 1)).toBe("2027-03-15");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
  });

  it("matches names the same way everywhere, accents and look-alikes included", () => {
    expect(looseKey("José Kim")).toBe("josekim");
    expect(looseKey("ＪＯＳＥ ＫＩＭ")).toBe("josekim");
    expect(venmoKey("Test-danger")).toBe(looseKey("test danger"));
  });

  it("keeps the booking sheet's key as it was, since calendar events carry it", () => {
    expect(danceKey("Pokémon")).toBe("pokémon");
    expect(danceKey("Diamonds: Wings")).toBe("diamondswings");
  });

  it("shows money the same way in Venmo lines and money tables", () => {
    for (const cents of [3500, 3550, 5, 0]) expect(venmoMoney(cents)).toBe(money(cents));
  });
});
