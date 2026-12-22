import { describe, expect, it } from "vitest";
import { deadlinePassed } from "../src/dances/dance";

describe("a dance's deadline, by the group's day", () => {
  it("hasn't passed at 9 PM in New York on the deadline day, though UTC is a day on", () => {
    expect(deadlinePassed({ deadline: "2027-01-09" }, new Date("2027-01-10T02:00:00Z"))).toBe(false);
  });
  it("has passed once it's the next day in New York", () => {
    expect(deadlinePassed({ deadline: "2027-01-09" }, new Date("2027-01-10T05:30:00Z"))).toBe(true);
  });
});
