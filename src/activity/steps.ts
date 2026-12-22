/**
 * The activity clock, part 9b: the inactive steps (rules only).
 *
 * Alina's marks on the "Step 9b: messages" tab (Dec 22): no DMs. Each month
 * the directors get a heads-up in #directors-bot-confirmation with a Pause
 * button per person; three days later the bot gives the Inactive role (at 6
 * months) and then pings people in #inactive-members, one post per stage and
 * deadline. Only the Inactive role can see that channel, so 5 months is in
 * the heads-up only, for directors to nudge. The deadline is the 1st of the
 * month they reach 9 months ("by March 1"). No welcome-back message: the
 * role just comes off.
 */
import { REMOVAL_AT, sheetMonth, type ClockLine, type Month } from "./clock";

/** What a person is due this month. "past" (9+ months) gets the role but no ping: removal is step 9c. */
export type StepStage = "warning" | "inactive" | "last-warning" | "past";

export interface Due {
  userId: string;
  name: string;
  stage: StepStage;
  months: number;
  /** The month their clock counts from: a new activity starts a new round of steps. */
  last: Month;
  /** The 1st of this month is their deadline (for 5 months: the day they become Inactive). */
  deadline: Month;
  /** Needs the Inactive role (6+ months and not given it yet this round). */
  giveRole: boolean;
}

/** What each person has been sent, per round (a round = one "last activity" month). */
export type StepsDone = Record<string, { last: Month; stages: StepStage[] }>;

/** Days between the directors' heads-up and the pings (Alina: three is fine). */
export const SEND_AFTER_DAYS = 3;

export function addMonths(month: Month, n: number): Month {
  const [y, m] = month.split("-").map(Number);
  const i = y! * 12 + (m! - 1) + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
}

/**
 * The deadline: the 1st of the month they reach `removalAt` months (last
 * active June, 9 months → March 1; Alina, Dec 22). `removalAt` is a setting
 * (`config:activity.removal_months`), so the deadline is easy to move.
 */
export function deadlineFor(last: Month, removalAt = REMOVAL_AT): Month {
  return addMonths(last, removalAt);
}

/**
 * Who is due a step this month, from the morning's clock. Each step is sent
 * once per round; someone who skipped a step (8 months at launch) gets only
 * the furthest one, plus the role.
 */
export function dueSteps(lines: ClockLine[], done: StepsDone, month: Month, removalAt = REMOVAL_AT): Due[] {
  const out: Due[] = [];
  for (const l of lines) {
    if (l.months === null || l.holding || l.months < 5) continue;
    const last = addMonths(month, -l.months);
    const rec = done[l.userId];
    const sent = rec?.last === last ? rec.stages : [];
    const deadline = deadlineFor(last, removalAt);
    const giveRole = l.months >= 6 && !sent.includes("inactive") && !sent.includes("past");
    let stage: StepStage | null = null;
    if (l.months >= removalAt) stage = sent.includes("past") ? null : "past";
    // The last warning is the month before removal, so it follows the removal setting.
    else if (l.months >= removalAt - 1) stage = sent.includes("last-warning") ? null : "last-warning";
    else if (l.months >= 6) stage = sent.includes("inactive") || sent.includes("last-warning") ? null : "inactive";
    else stage = sent.length ? null : "warning";
    if (!stage) continue;
    out.push({ userId: l.userId, name: l.name, stage, months: l.months, last, deadline: stage === "warning" ? addMonths(month, 1) : deadline, giveRole });
  }
  return out.sort((a, b) => b.months - a.months || a.name.localeCompare(b.name));
}

/** After sending: what's recorded for each person. */
export function markSent(done: StepsDone, sent: Due[]): StepsDone {
  const out = { ...done };
  for (const d of sent) {
    const rec = out[d.userId]?.last === d.last ? out[d.userId]! : { last: d.last, stages: [] };
    const stages = new Set(rec.stages);
    stages.add(d.stage);
    if (d.giveRole) stages.add("inactive");
    out[d.userId] = { last: d.last, stages: [...stages] };
  }
  return out;
}

/** "2027-03" → "March 1, 2027": the deadline day. */
export const firstOf = (m: Month) => {
  const [y, mm] = m.split("-");
  return `${new Date(Date.UTC(Number(y), Number(mm) - 1, 1)).toLocaleString("en-US", { month: "long", timeZone: "UTC" })} 1, ${y}`;
};

export const PINGS_PER_POST = 50;

/** The posts in #inactive-members: one per stage and deadline, so nobody shares a deadline that isn't theirs. */
export function pingPosts(due: Due[]): { stage: StepStage; deadline: Month; userIds: string[]; content: string }[] {
  const groups = new Map<string, Due[]>();
  for (const d of due) {
    // 5 months has no ping (#inactive-members is only for the Inactive role); 9+ is step 9c.
    if (d.stage === "past" || d.stage === "warning") continue;
    const k = `${d.stage}|${d.deadline}`;
    groups.set(k, [...(groups.get(k) ?? []), d]);
  }
  const order: StepStage[] = ["warning", "inactive", "last-warning"];
  return [...groups.values()]
    .sort((a, b) => order.indexOf(a[0]!.stage) - order.indexOf(b[0]!.stage) || a[0]!.deadline.localeCompare(b[0]!.deadline))
    .map((ds) => {
      const { stage, deadline } = ds[0]!;
      // Discord allows 2000 characters and 100 mentioned users a post: 50 a post fits both.
      const out = [];
      for (let i = 0; i < ds.length; i += PINGS_PER_POST) {
        const part = ds.slice(i, i + PINGS_PER_POST);
        out.push({ stage, deadline, userIds: part.map((d) => d.userId), content: pingText(stage, deadline, part.map((d) => `<@${d.userId}>`).join(" ")) });
      }
      return out;
    })
    .flat();
}

export function pingText(stage: StepStage, deadline: Month, pings: string): string {
  if (stage === "inactive") {
    // Alina's own #inactive-members wording, with the people tagged instead of the role.
    return `Hi ${pings}! Just a reminder that you must participate in a cover or a reel (if you are a Major) or a trainee cycle (if you are a Club) by **${firstOf(deadline).toUpperCase()}** in order to not be removed from the dance server. To be readmitted, you have to talk to a director. Thanks!`;
  }
  return `Hi ${pings}! This is your last reminder: you'll be removed from the RISK dance server on **${firstOf(deadline)}** unless you take part in a cover or a reel (Majors) or a trainee cycle (Clubs) before then. Being in a dance counts as soon as its lineup is locked. Talk to a director if you have any questions.`;
}

const STAGE_HEAD: Record<StepStage, string> = {
  warning: "**5 months**: no ping (only the Inactive role sees #inactive-members). Pause them, or give them a nudge yourselves",
  inactive: "**Becoming Inactive (6 months)**: the Inactive role, then the tag in #inactive-members",
  "last-warning": "**Last warning (8 months)**",
  past: "**9+ months**: the Inactive role only. Removal is the next step (9c), not built yet",
};

/** The directors' heads-up, on the first morning of the month with anyone due. */
export function headsUpText(due: Due[], sendOn: string): string {
  const out = [`**Activity clock: who's up this month.** The pings in #inactive-members go out on **${sendOn}**.`];
  for (const stage of ["warning", "inactive", "last-warning", "past"] as StepStage[]) {
    const ds = due.filter((d) => d.stage === stage);
    if (!ds.length) continue;
    out.push("", STAGE_HEAD[stage]);
    for (const d of ds) out.push(`<@${d.userId}>: ${d.months} months, last active ${sheetMonth(d.last)}${stage === "past" ? "" : stage === "warning" ? `, Inactive on ${firstOf(d.deadline)}` : `, deadline ${firstOf(d.deadline)}`}${d.giveRole && stage !== "inactive" && stage !== "past" ? " (and the Inactive role)" : ""}`);
  }
  out.push(
    "",
    "Press **Pause** if someone has an excused reason to be away. It sets them to Paused in the Member Directory, and their clock stops. To take a pause off, change their status back in the Directory. Someone missing a credit? Fix it before the pings go out.",
  );
  return out.join("\n");
}
