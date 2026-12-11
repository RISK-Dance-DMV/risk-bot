/**
 * The trainee list (design doc rank 7's Trainees table). Pure.
 *
 * Who is a trainee is the server's answer, not the bot's: everyone holding the
 * Club role who isn't a coach. The bot keeps a record per trainee for what the
 * server can't hold — when they started, how many cycles they've done or
 * skipped, and whether they're still in the program.
 *
 * Kept in the bot rather than in a sheet; the maintainer will copy it to one
 * later. Nothing here is ever shown to a trainee.
 */

export const TRAINEE_STATUSES = ["active", "graduated", "quit"] as const;
export type TraineeStatus = (typeof TRAINEE_STATUSES)[number];

export function isTraineeStatus(value: string): value is TraineeStatus {
  return (TRAINEE_STATUSES as readonly string[]).includes(value);
}

/**
 * Why someone graduated. Five completed cycles, or auditioning out: into both
 * Hearts and Spades (which the morning check sees for itself), or into one and
 * choosing to stop (which a coach marks).
 */
export type GraduatedBecause = "auditioned-out" | "coach" | "cycles";

export interface TraineeRecord {
  discordId: string;
  /** Server nickname at the last look — what coaches will recognise. */
  name: string;
  /** YYYY-MM-DD. Defaults to the day they joined the server; a coach can change it. */
  startedOn: string;
  cyclesCompleted: number;
  cyclesSkipped: number;
  /** How many of cyclesSkipped were excused. Never more than cyclesSkipped. */
  excusedSkips: number;
  status: TraineeStatus;
  graduatedBecause?: GraduatedBecause;
  /**
   * Set when a coach puts a graduate back to active. From then on the morning
   * check doesn't graduate them again for holding Hearts and Spades — the
   * coach already saw that and decided.
   */
  keepTraining?: boolean;
  /**
   * Set by the morning check when an active trainee no longer has the Club
   * role, or has left the server. Cleared if the role comes back. A flag for
   * a coach, never a change of status by itself: losing a role is something a
   * coach does on purpose or by mistake, and only they know which.
   */
  clubRoleMissingSince?: string;
  /**
   * Cycles already added to the counts above, by cycle ID, so closing the
   * same cycle twice can't count anyone twice. Absent on older records.
   */
  countedCycles?: string[];
  /** When they graduated (piece 7). Absent on graduates from before then. */
  graduatedOn?: string;
  /** The coaches' graduation card, with its Review & send. */
  graduationCardChannelId?: string;
  graduationCardMessageId?: string;
  /** Club off and Graduate on: done before the DM, kept so a retry can say so. */
  graduationRolesAt?: string;
  /** The graduation DM went out, and who sent it. */
  graduationSentAt?: string;
  graduationSentBy?: string;
  addedOn: string;
  /** "sync" for the morning check, otherwise the Discord ID of the coach. */
  addedBy: string;
  updatedOn?: string;
  updatedBy?: string;
}

/** A server member as the member list gives it. */
export interface MemberLike {
  user?: { id: string; username?: string; global_name?: string | null; bot?: boolean };
  nick?: string | null;
  roles?: string[];
  joined_at?: string;
}

export interface RosterRoles {
  club: string;
  coach: string | null;
  hearts: string | null;
  spades: string | null;
}

export function memberName(member: MemberLike): string {
  return member.nick || member.user?.global_name || member.user?.username || member.user?.id || "";
}

/** Holds both Hearts and Spades: auditioned out of the trainee program. */
export function inBothSubunits(roles: readonly string[], ids: RosterRoles): boolean {
  return !!ids.hearts && !!ids.spades && roles.includes(ids.hearts) && roles.includes(ids.spades);
}

/** On the list: the Club role, and not a coach. */
export function isTraineeMember(member: MemberLike, ids: RosterRoles): boolean {
  if (!member.user || member.user.bot) return false;
  const roles = member.roles ?? [];
  if (!roles.includes(ids.club)) return false;
  return !(ids.coach && roles.includes(ids.coach));
}

const dateOf = (iso: string | undefined, fallback: string): string =>
  iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : fallback;

export function newTrainee(
  member: MemberLike,
  now: string,
  addedBy: string,
): TraineeRecord {
  return {
    discordId: member.user!.id,
    name: memberName(member),
    startedOn: dateOf(member.joined_at, now.slice(0, 10)),
    cyclesCompleted: 0,
    cyclesSkipped: 0,
    excusedSkips: 0,
    status: "active",
    addedOn: now,
    addedBy,
  };
}

/**
 * The fields the morning check may write on an existing record. Only these —
 * so a coach's edit landing at the same moment is never undone by it.
 */
export type SyncPatch = Partial<
  Pick<TraineeRecord, "name" | "status" | "graduatedBecause" | "clubRoleMissingSince">
>;

export interface SyncPlan {
  added: TraineeRecord[];
  /** Active trainees who have just been seen without the Club role. */
  missing: { record: TraineeRecord; patch: SyncPatch }[];
  /** Trainees flagged missing whose Club role is back. */
  returned: { record: TraineeRecord; patch: SyncPatch }[];
  /** Active trainees now holding both Hearts and Spades. */
  graduated: { record: TraineeRecord; patch: SyncPatch }[];
  /** Name changes only — nothing to tell anyone about. */
  renamed: { record: TraineeRecord; patch: SyncPatch }[];
}

/**
 * What the morning check should change, given the list and the server as it is.
 *
 * Only active trainees are watched. Someone a coach marked graduated or quit
 * stays that way whatever their roles do, because that was a coach's call.
 */
export function planSync(
  records: readonly TraineeRecord[],
  members: readonly MemberLike[],
  ids: RosterRoles,
  now: string,
): SyncPlan {
  const plan: SyncPlan = { added: [], missing: [], returned: [], graduated: [], renamed: [] };
  const byId = new Map<string, MemberLike>();
  for (const member of members) if (member.user) byId.set(member.user.id, member);
  const listed = new Set(records.map((r) => r.discordId));

  for (const record of records) {
    if (record.status !== "active") continue;
    const member = byId.get(record.discordId);
    const roles = member?.roles ?? [];

    if (member && !record.keepTraining && inBothSubunits(roles, ids)) {
      plan.graduated.push({
        record,
        patch: {
          status: "graduated",
          graduatedBecause: "auditioned-out",
          clubRoleMissingSince: undefined,
        },
      });
      continue;
    }

    const hasClub = !!member && roles.includes(ids.club);
    if (!hasClub && !record.clubRoleMissingSince) {
      plan.missing.push({ record, patch: { clubRoleMissingSince: now } });
      continue;
    }
    if (hasClub && record.clubRoleMissingSince) {
      plan.returned.push({ record, patch: { clubRoleMissingSince: undefined } });
      continue;
    }

    if (member) {
      const name = memberName(member);
      if (name && name !== record.name) plan.renamed.push({ record, patch: { name } });
    }
  }

  for (const member of members) {
    if (!isTraineeMember(member, ids)) continue;
    if (listed.has(member.user!.id)) continue;
    // Already auditioned into both: never a trainee as far as the list goes.
    if (inBothSubunits(member.roles ?? [], ids)) continue;
    plan.added.push(newTrainee(member, now, "sync"));
  }

  return plan;
}

/** What a coach can change with `/coach edit`. */
export interface TraineeEdit {
  cyclesCompleted?: number;
  cyclesSkipped?: number;
  excusedSkips?: number;
  startedOn?: string;
  status?: string;
}

export type EditResult =
  | { ok: true; patch: Partial<TraineeRecord> }
  | { ok: false; reason: string };

const isCount = (n: number) => Number.isInteger(n) && n >= 0 && n <= 99;

function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * Checks an edit against the record it lands on, and returns only what
 * changes. Excused skips are checked against the skips *after* the edit, so
 * lowering both at once works.
 */
export function applyEdit(record: TraineeRecord, edit: TraineeEdit): EditResult {
  const patch: Partial<TraineeRecord> = {};
  for (const key of ["cyclesCompleted", "cyclesSkipped", "excusedSkips"] as const) {
    const value = edit[key];
    if (value === undefined) continue;
    if (!isCount(value)) return { ok: false, reason: "Counts are whole numbers from 0 to 99." };
    patch[key] = value;
  }
  if (edit.startedOn !== undefined) {
    const value = edit.startedOn.trim();
    if (!isRealDate(value)) return { ok: false, reason: "The start date goes as YYYY-MM-DD, e.g. 2025-03-01." };
    patch.startedOn = value;
  }
  if (edit.status !== undefined) {
    if (!isTraineeStatus(edit.status)) return { ok: false, reason: `"${edit.status}" isn't a status.` };
    patch.status = edit.status;
    if (edit.status === "graduated") {
      if (record.status !== "graduated") patch.graduatedBecause = "coach";
      patch.keepTraining = undefined;
    } else {
      patch.graduatedBecause = undefined;
      // Back to active from graduated: the coach has overruled graduation, so
      // the morning check mustn't graduate them again.
      if (edit.status === "active" && record.status === "graduated") patch.keepTraining = true;
    }
    // The missing-role flag is left alone: it says what's true of their roles,
    // and clearing it would only make the morning note say it again.
  }

  if (Object.keys(patch).length === 0) return { ok: false, reason: "Nothing to change — pick at least one thing to set." };

  const skipped = patch.cyclesSkipped ?? record.cyclesSkipped;
  const excused = patch.excusedSkips ?? record.excusedSkips;
  if (excused > skipped) {
    return {
      ok: false,
      reason: `Excused skips (${excused}) can't be more than cycles skipped (${skipped}).`,
    };
  }
  return { ok: true, patch };
}

/** One trainee, one line, for `/coach list` and the replies to add and edit. */
export function traineeLine(record: TraineeRecord): string {
  const counts =
    `${record.cyclesCompleted} done · ${record.cyclesSkipped} skipped` +
    (record.excusedSkips ? ` (${record.excusedSkips} excused)` : "");
  const flags = [
    record.clubRoleMissingSince ? "⚠️ no Club role" : "",
    record.status === "graduated"
      ? record.graduatedBecause === "auditioned-out"
        ? "auditioned out"
        : record.graduatedBecause === "cycles"
          ? "5 cycles"
          : ""
      : "",
  ].filter(Boolean);
  return (
    `**${record.name || "?"}** (<@${record.discordId}>) — started ${record.startedOn} · ${counts}` +
    (flags.length ? ` · ${flags.join(" · ")}` : "")
  );
}

/** `/coach list`: everyone, grouped by status, active first. */
export function rosterText(records: readonly TraineeRecord[]): string {
  if (records.length === 0) {
    return "The trainee list is empty. The morning check fills it, or add someone with `/coach add`.";
  }
  const sorted = [...records].sort((a, b) => a.name.localeCompare(b.name));
  const heading: Record<TraineeStatus, string> = {
    active: "Active",
    graduated: "Graduated",
    quit: "Quit",
  };
  const sections: string[] = [];
  for (const status of TRAINEE_STATUSES) {
    const group = sorted.filter((r) => r.status === status);
    if (group.length === 0) continue;
    sections.push([`**${heading[status]} (${group.length})**`, ...group.map(traineeLine)].join("\n"));
  }
  return sections.join("\n\n");
}

/** The morning note for coaches, or null when nothing worth saying changed. */
export function syncNote(plan: SyncPlan): string | null {
  const lines: string[] = [];
  // The name as well as the mention: a mention of someone who has left, or
  // whom the phone app hasn't loaded, shows as a number.
  const names = new Map<string, string>();
  for (const r of plan.added) names.set(r.discordId, r.name);
  for (const c of [...plan.graduated, ...plan.missing, ...plan.returned]) names.set(c.record.discordId, c.record.name);
  const mention = (id: string) => (names.get(id) ? `${names.get(id)} (<@${id}>)` : `<@${id}>`);
  if (plan.added.length) {
    lines.push(`➕ **Added to the trainee list:** ${plan.added.map((r) => mention(r.discordId)).join(", ")}`);
  }
  if (plan.graduated.length) {
    lines.push(
      `🎓 **Graduated — now in both Hearts and Spades:** ${plan.graduated.map((g) => mention(g.record.discordId)).join(", ")}`,
    );
  }
  if (plan.missing.length) {
    lines.push(
      `⚠️ **No longer have the Club role** (or left the server): ` +
        `${plan.missing.map((m) => mention(m.record.discordId)).join(", ")}. ` +
        "They stay on the list as active. If they've quit, mark it with `/coach edit`.",
    );
  }
  if (plan.returned.length) {
    lines.push(`↩️ **Club role is back:** ${plan.returned.map((r) => mention(r.record.discordId)).join(", ")}`);
  }
  return lines.length ? lines.join("\n") : null;
}
