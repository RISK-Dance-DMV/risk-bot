import { describe, expect, it } from "vitest";
import { LEADER_RESOURCES_CHANNEL, schedulingSteps } from "../src/dances/lock";

describe("the scheduling steps on the control panel", () => {
  it("send leaders to #dance-leader-resources for the when2dance guide, booking how-tos and logins (Alina, Dec 23)", () => {
    const out = schedulingSteps({ name: "Genie" }, "ch", null).join("\n");
    expect(out).toContain(`1️⃣ **Pick times** most dancers can make on when2dance. How-to: <#${LEADER_RESOURCES_CHANNEL}>`);
    expect(out).toContain(`2️⃣ **Find a space**: the sheet's Spaces tab has spaces (free ones too), prices and where to book each. How to book and logins: <#${LEADER_RESOURCES_CHANNEL}>`);
    // No when2dance: no how-to for it.
    expect(schedulingSteps({ name: "Genie", noWhen2dance: true }, "ch", null).join("\n")).toContain("1️⃣ **Pick times** most dancers can make (ask in the channel).");
  });
});

import { withIntro } from "../src/dances/dance";

describe("the line under Why are you asked to log it here?", () => {
  it("is there at every stage, and closes the booking part when it's shown", () => {
    const line = "━━━━━━━━━━━━━━━━━━━━";
    // Scheduling: no booking part, so one line between the why and the steps.
    const scheduling = withIntro({ name: "Genie" }, null, () => "👉 **What to do now: scheduling**", undefined, false);
    expect(scheduling).toContain(`counts towards members' activity.\n\n${line}\n\n👉 **What to do now: scheduling**`);
    // Locked: the booking part sits between two lines.
    const locked = withIntro({ name: "Genie" }, null, () => "## 🔒 Locked", undefined, true, null, false);
    expect(locked).toContain(`counts towards members' activity.\n\n${line}\n\n🏠 **Figuring out locations?**`);
    expect(locked).toContain(`feel free to add them all.\n\n${line}\n\n## 🔒 Locked`);
  });
});
