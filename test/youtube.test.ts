import { describe, expect, it } from "vitest";
import { crewCandidates, crewKey, isPrimarilyMM, parseCrew, unlinkedFits } from "../src/activity/youtube";
import type { DirectoryRow } from "../src/activity/clock";

// The layout of RISK's descriptions (shape only; names made up).
const DESCRIPTION = `Watch these amazing RISK members perform!! Please like and subscribe ❤

🌹 Members 🌹
Ivy (  / dancvy  ) as Wonyoung
Mia (  / mia.dance  ) as Minju

🤸Led by Mia

Videography: 
📸 Nomar

Editing:
🎞 Mia

Social Media:
📱 Ana &amp; Tess

We do not own the music or choreography in this video.

Would you like to join us? Apply here: https://forms.gle/x
Instagram:   / risk.dance`;

const row = (n: number, name: string, extra: Partial<DirectoryRow> = {}): DirectoryRow => ({
  row: n, name, subunit: "Heart", status: "Active", lastDancer: "", lastMM: "", discord: "", ...extra,
});

describe("YouTube crew lines", () => {
  it("reads the label-then-names layout, and nothing from the Members block or the footer", () => {
    expect(parseCrew(DESCRIPTION)).toEqual([
      { role: "Videography", name: "Nomar" },
      { role: "Editing", name: "Mia" },
      { role: "Social Media", name: "Ana" },
      { role: "Social Media", name: "Tess" },
    ]);
  });

  it("reads one-line crew lines too", () => {
    expect(parseCrew("Editing: Ana, Leo\nFilmed by Kim (@kimfilms)\nSocial media - Jo and Bo")).toEqual([
      { role: "Editing", name: "Ana" },
      { role: "Editing", name: "Leo" },
      { role: "Videography", name: "Kim" },
      { role: "Social Media", name: "Jo" },
      { role: "Social Media", name: "Bo" },
    ]);
  });

  it("a name counts only when one linked row fits it, by full name or first name", () => {
    const linked = [
      { userId: "1", row: row(2, "Mia Park") },
      { userId: "2", row: row(3, "Ana Lee") },
      { userId: "3", row: row(4, "Ana Kim") },
    ];
    expect(crewCandidates("Mia", linked)).toEqual(["1"]);
    expect(crewCandidates("mía", linked)).toEqual(["1"]);
    expect(crewCandidates("Ana", linked)).toEqual(["2", "3"]);
    expect(crewCandidates("Ana Kim", linked)).toEqual(["3"]);
    expect(crewCandidates("Nomar", linked)).toEqual([]);
    expect(crewKey("abc", "Ana Lee")).toBe("abc|analee");
  });

  it("stops at links, cast lines and the footer even without a blank line; 'Edition' isn't Editing", () => {
    expect(parseCrew("Social Media:\n📱 Ana\nInstagram: https://www.instagram.com/risk.dance\nTikTok: x")).toEqual([{ role: "Social Media", name: "Ana" }]);
    expect(parseCrew("Videography:\n📸 Nomar\nLed by Aneesa")).toEqual([{ role: "Videography", name: "Nomar" }]);
    expect(parseCrew("Editing:\n🎞 Mia\n🌹 Members 🌹\nIvy as Wonyoung")).toEqual([{ role: "Editing", name: "Mia" }]);
    expect(parseCrew("Edition: Dance Break Version")).toEqual([]);
  });

  it("an unlinked row that fits too makes a single linked fit a question", () => {
    const rows = [row(2, "Ana Lee"), row(3, "Ana Kim")];
    expect(unlinkedFits("Ana", rows, new Set([2]))).toBe(1);
    expect(unlinkedFits("Ana Lee", rows, new Set([2]))).toBe(0);
  });

  it("Primarily M&M rows", () => {
    expect(isPrimarilyMM(row(2, "A", { subunit: "Primarily M&M" }))).toBe(true);
    expect(isPrimarilyMM(row(2, "A", { subunit: "Heart" }))).toBe(false);
  });
});
