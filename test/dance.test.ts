/** Dance leader tools, step 1: the rules and the words. */
import { describe, expect, it } from "vitest";
import {
  cardPayload,
  checkNewDance,
  danceCustomId,
  danceIdFor,
  depositChoices,
  depositLine,
  isReady,
  missing,
  panelPayload,
  previewPayload,
  parseDanceCustomId,
  parseMessageLink,
  practicesCovered,
  progressLine,
  reactorsPayload,
  signupPostPayload,
  signupViewPayload,
  type DanceRecord,
  type NewDanceInput,
  type SignupView,
} from "../src/dances/dance";

const TODAY = new Date("2027-01-02T15:00:00Z");
const DUMP = "https://discord.com/channels/1/2/3";

const input = (over: Partial<NewDanceInput> = {}): NewDanceInput => ({
  name: "Genie",
  dumpUrl: DUMP,
  deadline: "Jan 9",
  starts: "Jan 10",
  ends: "Feb 22",
  deposit: 25,
  coLeaderIds: [],
  ...over,
});

const opts = { trial: false, test: false, leaderId: "100" };

const dance = (over: Partial<DanceRecord> = {}): DanceRecord => ({
  id: "genie-ab12",
  name: "Genie",
  artist: "SNSD",
  test: false,
  dumpUrl: DUMP,
  leaderId: "100",
  coLeaderIds: [],
  trial: false,
  deadline: "2027-01-09",
  startsOn: "2027-01-10",
  endsOn: "2027-02-22",
  castSize: 8,
  deposit: 25,
  createdAt: TODAY.toISOString(),
  stage: "signups",
  ...over,
});

const view = (over: Partial<SignupView["signup"]> = {}, receipt = false): SignupView => ({
  signup: { danceId: "genie-ab12", userId: "200", name: "Ana", signedUpAt: TODAY.toISOString(), ...over },
  ...(receipt ? { receipt: { danceId: "genie-ab12", userId: "200", by: "1", at: TODAY.toISOString() } } : {}),
});

describe("/dance new checks", () => {
  it("reads the dates, taking start and end on or after the deadline", () => {
    expect(checkNewDance(input(), opts, TODAY)).toEqual({
      ok: true,
      name: "Genie",
      deadline: "2027-01-09",
      startsOn: "2027-01-10",
      endsOn: "2027-02-22",
    });
  });

  it("names a test dance test-…, once", () => {
    const res = checkNewDance(input({ name: "test-Genie" }), { ...opts, test: true }, TODAY);
    expect(res.ok && res.name).toBe("test-Genie");
  });

  it("needs a supporting leader for a trial leader", () => {
    expect(checkNewDance(input(), { ...opts, trial: true }, TODAY).ok).toBe(false);
    expect(checkNewDance(input({ supportingLeaderId: "300" }), { ...opts, trial: true }, TODAY).ok).toBe(true);
  });

  it("keeps the deposit to $0–$35", () => {
    expect(checkNewDance(input({ deposit: 36 }), opts, TODAY).ok).toBe(false);
    expect(checkNewDance(input({ deposit: -1 }), opts, TODAY).ok).toBe(false);
    expect(checkNewDance(input({ deposit: 0 }), opts, TODAY).ok).toBe(true);
    expect(checkNewDance(input({ deposit: 35 }), opts, TODAY).ok).toBe(true);
  });

  it("refuses a dump link that isn't a message link, but takes a deadline that has passed", () => {
    expect(checkNewDance(input({ dumpUrl: "https://example.com" }), opts, TODAY).ok).toBe(false);
    expect(checkNewDance(input({ deadline: "2027-01-01" }), opts, TODAY)).toMatchObject({ ok: true, deadline: "2027-01-01" });
    // The preview shows the post as it will go up: past the deadline, Sign up still works.
    const out = previewPayload(dance({ deadline: "2027-01-01" }), null, undefined, TODAY).content!;
    expect(out).toContain("has passed the deadline, but you can still sign up here");
    expect(out).not.toContain("Sign-ups are open until");
    // A dance that has already ended is still refused.
    expect(checkNewDance(input({ deadline: "2026-12-20", starts: "2026-12-21", ends: "2026-12-30" }), opts, TODAY).ok).toBe(false);
  });

  it("refuses an end before the start", () => {
    expect(checkNewDance(input({ starts: "2027-02-10", ends: "2027-02-01" }), opts, TODAY).ok).toBe(false);
  });

  it("doesn't let the leader list themselves as a co-leader", () => {
    expect(checkNewDance(input({ coLeaderIds: ["100"] }), opts, TODAY).ok).toBe(false);
  });
});

describe("only name, dates and deposit are required", () => {
  it("works without a dump link or paying dancers, and checks paying dancers when given", () => {
    expect(checkNewDance(input({ dumpUrl: undefined }), opts, TODAY).ok).toBe(true);
    expect(checkNewDance(input({ castSize: 8 }), opts, TODAY).ok).toBe(true);
    expect(checkNewDance(input({ castSize: 41 }), opts, TODAY).ok).toBe(false);
    expect(depositLine({ deposit: 25 })).toContain("8 dancers: $200, about 1 to 3 studio practices");
    expect(depositLine({ deposit: 25, castSize: 8 })).toContain("about 1 to 3 studio practices");
  });

  it("the panel header reads cleanly with or without paying dancers", () => {
    expect(panelPayload(dance(), [], TODAY).content).toContain("## 📝 Sign-up Info\n**Total budget:** $200 · 8 paying dancers ($25 each)\n");
    expect(panelPayload(dance({ castSize: 1 }), [], TODAY).content).toContain("**Total budget:** $25 · 1 paying dancer\n");
    expect(panelPayload(dance({ castSize: undefined }), [], TODAY).content).toContain("**Total budget:** $25 per dancer\n");
    // A $0 dance just says there's no deposit.
    expect(panelPayload(dance({ deposit: 0 }), [], TODAY).content).toContain("**Total budget:** no deposit\n");
    expect(panelPayload(dance({ deposit: 0 }), [], TODAY).content).not.toContain("paying dancers");
  });

  it("a dance started before subunit was dropped still shows it; a new one doesn't", () => {
    expect(cardPayload(dance({ subunit: "Hearts" }), 0, TODAY).content).toContain("\nHearts · **Leader:**");
    expect(cardPayload(dance(), 0, TODAY).content).not.toContain("Hearts");
  });
});

describe("the deposit box suggests amounts with what they cover", () => {
  it("works it out for the paying dancers typed, with the typed amount first", () => {
    const choices = depositChoices(8, "25");
    expect(choices[0]).toEqual({ name: "$25 each · $200 total for 8 dancers · about 1 to 3 studio practices", value: 25 });
    expect(choices.map((c) => c.value)).toEqual([25, 0, 5, 10, 15, 20, 30, 35]);
    expect(choices.every((c) => c.name.length <= 100)).toBe(true);
  });

  it("assumes 8 dancers when none are typed yet, and ignores an amount out of range", () => {
    expect(depositChoices(undefined, "99")[0]!.value).toBe(0);
    expect(depositChoices(undefined, "")[5]!.name).toContain("for 8 dancers");
  });
});

describe("deposit ranges match the spec's table for 8 dancers", () => {
  it.each([
    [15, 1, 2],
    [25, 1, 3],
    [35, 2, 4],
  ])("$%i covers %i to %i practices", (deposit, low, high) => {
    expect(practicesCovered(deposit, 8)).toEqual({ low, high });
  });
});

describe("ids and links", () => {
  it("custom ids round-trip", () => {
    expect(parseDanceCustomId(danceCustomId("recv", "genie-ab12", "200"))).toEqual({
      action: "recv",
      danceId: "genie-ab12",
      userId: "200",
    });
    expect(parseDanceCustomId("dance|nope|x")).toBeNull();
    expect(parseDanceCustomId("grad|go|x")).toBeNull();
  });

  it("dance ids are readable and safe in a custom id", () => {
    expect(danceIdFor("test-Genie!", "K3f9")).toBe("test-genie-k3f9");
    expect(danceIdFor("소원", "ab12")).toBe("dance-ab12");
  });

  it("reads a message link", () => {
    expect(parseMessageLink(DUMP)).toEqual({ guildId: "1", channelId: "2", messageId: "3" });
    expect(parseMessageLink("https://discord.com/channels/1/2")).toBeNull();
  });
});

describe("what's missing", () => {
  it("needs when2dance and a received deposit", () => {
    expect(missing(dance(), view())).toEqual(["when2dance", "deposit"]);
    expect(missing(dance(), view({ datesAt: "x", paid: { method: "zelle", at: "x" } }))[0]).toContain("Zelle");
    expect(isReady(dance(), view({ datesAt: "x" }, true))).toBe(true);
  });

  it("a no-deposit dance only needs when2dance", () => {
    expect(isReady(dance({ deposit: 0 }), view({ datesAt: "x" }))).toBe(true);
  });

  it("a dance without when2dance never asks for it, so older records still do", () => {
    expect(missing(dance({ noWhen2dance: true }), view())).toEqual(["deposit"]);
    expect(isReady(dance({ noWhen2dance: true, deposit: 0 }), view())).toBe(true);
    expect(missing(dance({ deposit: 0 }), view())).toEqual(["when2dance"]);
  });
});

describe("messages", () => {
  it("the card shows the progress line and the deadline", () => {
    const content = cardPayload(dance(), 6, TODAY).content!;
    expect(content).toContain(progressLine("Sign-ups"));
    expect(content).toContain("**👉 📝 Sign-ups**  →  👯 Lineup  →  📅 Scheduling  →  🔒 Lock  →  ✅ Final check  →  🎬 Done");
    expect(progressLine("Lock")).toContain("~~📝 Sign-ups~~  →");
    expect(progressLine("Lock")).toContain("**👉 🔒 Lock**");
    expect(content).toContain("waiting for sign-ups until Sat Jan 9 (6 signed up so far)");
  });

  it("the sign-up post is short: deadline, who leads it, the dates and Sign up, pinging nobody but leaders", () => {
    const post = signupPostPayload(dance(), "https://w2d");
    expect(post.content).toBe(
      "## Genie (SNSD)\nSign-ups are open until **Sat Jan 9**!\nLed by <@100>.\n\n📅 **Projected dance timeline:** Jan 10 to Feb 22\n\nPress the **Sign up** button to show interest.",
    );
    expect(JSON.stringify(post.components)).toContain("dance|signup|genie-ab12");
    expect(post.allowed_mentions).toEqual({ parse: [], users: ["100"] });
  });

  it("the sign-up post leaves when2dance and payment to Sign up", () => {
    for (const d of [dance(), dance({ noWhen2dance: true }), dance({ deposit: 0 })]) {
      const post = signupPostPayload(d, "https://w2d", { venmo: true }).content!;
      expect(post).not.toContain("when2dance");
      expect(post).not.toContain("Venmo");
      expect(post).not.toContain("Zelle");
    }
  });

  it("the sign-up post names co-leaders and the supporting leader, and says when the deadline has passed", () => {
    const post = signupPostPayload(dance({ coLeaderIds: ["101", "102"], supportingLeaderId: "103" }), null, { closed: true }).content!;
    expect(post).toContain("Led by <@100>, <@101> and <@102>, with supporting leader <@103>.");
    expect(post).toContain("has passed the deadline, but you can still sign up here");
  });

  it("Sign up shows the when2dance dates and the deposit with its Venmo note", () => {
    const pay = signupViewPayload(dance(), view(), { now: TODAY, when2danceUrl: "https://w2d" }).content!;
    expect(pay).toContain("Fill in Jan 10 to Feb 22 on your [when2dance](https://w2d) tab");
    expect(pay).toContain("⬜ **1. when2dance**\nFill in Jan 10 to Feb 22");
    expect(pay).toContain('⬜ **2. Pay the $25 deposit**\n- Venmo @risky-aliners with the note **"Genie"**\n- or Zelle 571-271-2663');
  });

  it("Sign up explains the deposit under its step, and not on a dance with no deposit", () => {
    const pay = signupViewPayload(dance(), view(), { now: TODAY, when2danceUrl: "https://w2d" }).content!;
    expect(pay).toContain("- or Zelle 571-271-2663\n\n💸 Your deposit covers studio costs, split evenly between dancers.");
    expect(pay).toContain("*Not in the lineup? You get your whole deposit back, as a refund or as credit for your next dance.*");
    expect(signupViewPayload(dance({ deposit: 0 }), view(), { now: TODAY, when2danceUrl: "https://w2d" }).content).not.toContain("💸");
    expect(signupViewPayload(dance({ diamonds: {} as never }), view(), { now: TODAY, when2danceUrl: "https://w2d" }).content).toContain("*Not in the final dancers?");
  });

  it("Sign up without when2dance shows no when2dance line or button", () => {
    const pay = signupViewPayload(dance({ noWhen2dance: true }), view(), { now: TODAY, when2danceUrl: "https://w2d" });
    expect(pay.content).not.toContain("when2dance");
    expect(JSON.stringify(pay.components)).not.toContain("dance|dates");
    expect(JSON.stringify(pay.components)).toContain("dance|venmo");
    const free = signupViewPayload(dance({ noWhen2dance: true, deposit: 0 }), view(), { now: TODAY });
    expect(free.content).toContain("you're signed up!\nThat's all!");
    expect(free.components).toEqual([]);
  });

  it("Zelle says \"instead\" when the Venmo check is on, since Venmo has no button then", () => {
    expect(JSON.stringify(signupViewPayload(dance(), view(), { now: TODAY, venmo: true }).components)).toContain("Paid by Zelle instead");
    const off = JSON.stringify(signupViewPayload(dance(), view(), { now: TODAY }).components);
    expect(off).toContain('"Paid by Zelle"');
    expect(off).toContain("Paid by Venmo");
  });

  it("the panel counts a no-when2dance, no-deposit sign-up as done", () => {
    const panel = panelPayload(dance({ noWhen2dance: true, deposit: 0 }), [view()], TODAY).content!;
    expect(panel).toContain("✋ **Signed up (1)**\n• <@200> ✅");
  });

  it("the preview shows the post and what each button does", () => {
    const out = previewPayload(dance(), null, { detailsId: "d" }).content!;
    expect(out).toContain("### 👀 Here is a preview of what will be posted in #dance-coordination:\n> ## Genie (SNSD)\n> Sign-ups are open");
    expect(out).toContain("**What would you like to do?**\n✅ **Post** if it looks good\n✏️ **Edit details** to change something");
    expect(previewPayload(dance({ test: true })).content).toContain("posted in #test-dance-coordination:");
    expect(out).toContain("**What dancers do after they sign up**\n1. Fill out when2dance for **Jan 10 to Feb 22**\n2. Pay the **$25** deposit\n\n**Need to change that?**\n• No when2dance: **Edit details** > **Extras**\n• No deposit: **Edit details** > **Dance basics** > **$0**");
    expect(previewPayload(dance({ noWhen2dance: true, deposit: 0 }), null, { detailsId: "d" }).content).toContain("Nothing else: pressing **Sign up** is all.");
    expect(previewPayload(dance({ noWhen2dance: true }), null, { detailsId: "d" }).content).toContain("sign up**\n1. Pay the **$25** deposit\n\n**Need to change that?**\n• No deposit: **Edit details** > **Dance basics** > **$0**");
    const blocked = previewPayload(dance(), null, { detailsId: "d", blocker: "A trial leader needs a supporting leader." }).content!;
    expect(blocked).toContain("⚠️ A trial leader needs a supporting leader.");
    expect(blocked).not.toContain("**Post** - ");
  });

  it("Sign up says which dates to fill in, and the late note after the deadline", () => {
    const before = signupViewPayload(dance(), view(), { now: TODAY, when2danceUrl: "https://w2d" }).content!;
    expect(before).toContain("Fill in Jan 10 to Feb 22 on your [when2dance](https://w2d) tab");
    expect(before).not.toContain("passed the deadline");
    const after = signupViewPayload(dance(), view(), { now: new Date("2027-01-10T15:00:00Z") }).content!;
    expect(after).toContain("Genie has passed the deadline, but you can still sign up here and talk to the leader.");
  });

  it("Sign up hides the pay buttons once the deposit is received", () => {
    const done = JSON.stringify(signupViewPayload(dance(), view({ datesAt: "x" }, true), { now: TODAY }).components);
    expect(done).not.toContain("dance|zelle");
    expect(done).not.toContain("dance|venmo");
  });

  it("the panel lists who's done and what the rest still need, without pinging", () => {
    const panel = panelPayload(
      dance(),
      [view({ datesAt: "x" }, true), { ...view(), signup: { ...view().signup, userId: "201" } }],
      TODAY,
    );
    expect(panel.content).toContain("✋ **Signed up (2)**\n• <@201>: when2dance, deposit remaining\n• <@200> ✅");
    expect(panel.allowed_mentions).toEqual({ parse: [] });
  });

  it("a test dance never pings the people who reacted", () => {
    expect(reactorsPayload(dance({ test: true }), ["5"])!.allowed_mentions).toEqual({ parse: [] });
    expect(reactorsPayload(dance(), ["5"])!.allowed_mentions).toEqual({ parse: [], users: ["5"] });
    expect(reactorsPayload(dance(), [])).toBeNull();
  });

  it("the panel stays under Discord's limit with a big sign-up", () => {
    const many = Array.from({ length: 80 }, (_, i) => ({
      ...view(),
      signup: { ...view().signup, userId: `${100000000000000000 + i}` },
    }));
    const content = panelPayload(dance(), many, TODAY).content!;
    expect(content.length).toBeLessThanOrEqual(2000);
    expect(content).toMatch(/…and \d+ more/);
  });
});
