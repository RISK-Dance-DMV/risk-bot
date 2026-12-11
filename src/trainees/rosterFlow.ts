/**
 * The trainee list: storage, the morning check, and what `/coach` does to it.
 *
 * Records live in KV, one per trainee. KV has no compare-and-set and reads can
 * be a minute stale, so every write here is a patch laid onto the record as it
 * is read just before writing, and the morning check only writes when it has
 * something to change. The morning check and a coach's edit touch different
 * fields, so in sequence neither undoes the other. Within about a minute of
 * each other they still can — a stale read written back — which is KV's limit,
 * the same one Diamonds lives with until both move to D1.
 */
import { getCoachRoleId, getSubunitRoleId } from "../config/directors";
import { isEnabled } from "../config/flags";
import { DiscordError, listGuildMembers, postToChannelByName } from "../discord/rest";
import { splitPayload } from "../discord/split";
import type { Env } from "../env";
import { countPatch, type CloseOutcome } from "../cycles/closeout";
import { postGraduationCard } from "./graduationFlow";
import {
  applyEdit,
  isTraineeMember,
  newTrainee,
  planSync,
  syncNote,
  type MemberLike,
  type RosterRoles,
  type TraineeEdit,
  type TraineeRecord,
} from "./roster";

const RECORD_PREFIX = "trainee:rec:";
const recordKey = (discordId: string) => `${RECORD_PREFIX}${discordId}`;
/** The one problem the morning check last reported, so it's said once, not daily. */
const REPORTED_KEY = "trainee:sync-reported";

export async function getTrainee(env: Env, discordId: string): Promise<TraineeRecord | null> {
  return env.KV.get<TraineeRecord>(recordKey(discordId), "json");
}

export async function listTrainees(env: Env): Promise<TraineeRecord[]> {
  const records: TraineeRecord[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.KV.list({ prefix: RECORD_PREFIX, cursor });
    const batch = await Promise.all(
      page.keys.map((key) => env.KV.get<TraineeRecord>(key.name, "json")),
    );
    for (const record of batch) if (record) records.push(record);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return records;
}

/**
 * Lays `patch` onto the record as it is now. An `undefined` in the patch
 * removes that field. Returns the record as written, or null if it's gone.
 */
export async function patchTrainee(
  env: Env,
  discordId: string,
  patch: Partial<TraineeRecord>,
): Promise<TraineeRecord | null> {
  const fresh = await getTrainee(env, discordId);
  if (!fresh) return null;
  const merged = { ...fresh, ...patch } as TraineeRecord;
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete (merged as unknown as Record<string, unknown>)[key];
  }
  await env.KV.put(recordKey(discordId), JSON.stringify(merged));
  return merged;
}

/** Creates a record only if there isn't one — a re-run never resets anyone. */
async function createTrainee(env: Env, record: TraineeRecord): Promise<boolean> {
  if (await getTrainee(env, record.discordId)) return false;
  await env.KV.put(recordKey(record.discordId), JSON.stringify(record));
  return true;
}

async function rosterRoles(env: Env): Promise<RosterRoles | null> {
  const [club, coach, hearts, spades] = await Promise.all([
    getSubunitRoleId(env, "Clubs"),
    getCoachRoleId(env),
    getSubunitRoleId(env, "Hearts"),
    getSubunitRoleId(env, "Spades"),
  ]);
  return club ? { club, coach, hearts, spades } : null;
}

async function tellCoaches(env: Env, content: string): Promise<void> {
  // In parts: the first morning can add the whole server, which is far past
  // Discord's 2000 characters.
  for (const part of splitPayload({
    content,
    // Names, not pings: this is a record of what changed, read when convenient.
    allowed_mentions: { parse: [] },
  })) {
    await postToChannelByName(env, env.GUILD_DANCE_ID, env.CH_COACHES_CONFIRMATION, part);
  }
}

/** Says a problem once; a later different problem, or a fix, resets it. */
async function reportOnce(env: Env, problem: string | null): Promise<void> {
  const last = await env.KV.get(REPORTED_KEY);
  if (problem === null) {
    if (last !== null) await env.KV.delete(REPORTED_KEY);
    return;
  }
  if (last === problem) return;
  await tellCoaches(env, problem);
  await env.KV.put(REPORTED_KEY, problem);
}

export interface SyncResult {
  skipped?: "flag_off" | "no_club_role" | "no_member_access";
  added: number;
  missing: number;
  returned: number;
  graduated: number;
}

const NO_ACCESS =
  "⚠️ **The trainee list can't read the server's member list.** Switch on " +
  "**Server Members Intent** in the Discord Developer Portal (the bot → Bot → " +
  "Privileged Gateway Intents). Until then, add trainees with `/coach add`.";

const NO_CLUB_ROLE =
  "⚠️ **The trainee list doesn't know which role is Club.** It needs " +
  "`config:role.clubs` set to the Club role's ID.";

/** Daily: brings the list in line with who holds the Club role. */
export async function runTraineeSync(env: Env, now = new Date()): Promise<SyncResult> {
  const none = { added: 0, missing: 0, returned: 0, graduated: 0 };
  if (!(await isEnabled(env, "trainee_list"))) return { skipped: "flag_off", ...none };

  const ids = await rosterRoles(env);
  if (!ids) {
    await reportOnce(env, NO_CLUB_ROLE);
    return { skipped: "no_club_role", ...none };
  }

  let members: MemberLike[];
  try {
    members = (await listGuildMembers(env, env.GUILD_DANCE_ID)) as MemberLike[];
  } catch (err) {
    // 403 is the missing intent. Anything else is a real failure, and the job
    // runner reports those.
    if (err instanceof DiscordError && err.status === 403) {
      await reportOnce(env, NO_ACCESS);
      return { skipped: "no_member_access", ...none };
    }
    throw err;
  }
  await reportOnce(env, null);

  const stamp = now.toISOString();
  const records = await listTrainees(env);
  const plan = planSync(records, members, ids, stamp);

  const added: TraineeRecord[] = [];
  for (const record of plan.added) if (await createTrainee(env, record)) added.push(record);
  const graduation = await isEnabled(env, "graduation");
  for (const change of [...plan.graduated, ...plan.missing, ...plan.returned, ...plan.renamed]) {
    // The graduation date goes in the same save as the status.
    const patch = graduation && plan.graduated.includes(change as never) ? { ...change.patch, graduatedOn: stamp } : change.patch;
    await patchTrainee(env, change.record.discordId, patch);
  }
  // Auditioned into both Hearts and Spades: a graduation card like any other,
  // so they get the Graduate role and a message once a coach has read it.
  // Also anyone graduated while the switch was on whose card never went up (a
  // refused save, a failed post): every morning tries again until it's there.
  if (graduation) {
    const waiting = new Set([
      ...plan.graduated.map((g) => g.record.discordId),
      ...records
        .filter((r) => r.status === "graduated" && r.graduatedOn && !r.graduationCardMessageId)
        .map((r) => r.discordId),
    ]);
    for (const id of waiting) {
      try {
        await postGraduationCard(env, id);
      } catch (err) {
        console.error("couldn't post the graduation card", id, err);
      }
    }
  }

  const note = syncNote({ ...plan, added });
  if (note) await tellCoaches(env, note);

  return {
    added: added.length,
    missing: plan.missing.length,
    returned: plan.returned.length,
    graduated: plan.graduated.length,
  };
}

export type RosterResult =
  | { ok: true; record: TraineeRecord }
  | { ok: false; reason: string };

/** `/coach add` — someone with the Club role, straight away. */
export async function addTrainee(
  env: Env,
  member: MemberLike,
  coachId: string,
  now = new Date(),
): Promise<RosterResult> {
  const id = member.user?.id;
  if (!id) return { ok: false, reason: "Couldn't tell who that is." };
  if (member.user?.bot) return { ok: false, reason: "That's a bot." };

  const existing = await getTrainee(env, id);
  if (existing) return { ok: false, reason: `<@${id}> is already on the list.` };

  const ids = await rosterRoles(env);
  if (!ids) return { ok: false, reason: "The Club role isn't set up: `config:role.clubs` needs its ID." };
  if (!isTraineeMember(member, ids)) {
    return {
      ok: false,
      reason: (member.roles ?? []).includes(ids.club)
        ? `<@${id}> is a coach, so they don't go on the trainee list.`
        : `<@${id}> doesn't have the Club role. Give them the role first.`,
    };
  }

  const record = newTrainee(member, now.toISOString(), coachId);
  if (!(await createTrainee(env, record))) {
    return { ok: false, reason: `<@${id}> is already on the list.` };
  }
  return { ok: true, record };
}

/**
 * Adds one closed cycle to a trainee's counts — once. Read fresh, and skipped
 * if this cycle is already among the ones counted, so a second press of
 * [Close cycle] (or a retry after a failure part-way) counts nobody twice.
 */
export async function countCycle(
  env: Env,
  discordId: string,
  cycleId: string,
  outcome: CloseOutcome,
  coachId: string,
  now = new Date(),
): Promise<{ record: TraineeRecord; counted: boolean } | null> {
  const record = await getTrainee(env, discordId);
  if (!record) return null;
  if (record.countedCycles?.includes(cycleId)) return { record, counted: false };
  const written = await patchTrainee(env, discordId, {
    ...countPatch(record, outcome),
    countedCycles: [...(record.countedCycles ?? []), cycleId],
    updatedOn: now.toISOString(),
    updatedBy: coachId,
  });
  return written ? { record: written, counted: true } : null;
}

/** `/coach edit` — counts, start date or status. */
export async function editTrainee(
  env: Env,
  discordId: string,
  edit: TraineeEdit,
  coachId: string,
  now = new Date(),
  opts: { stampGraduation?: boolean } = {},
): Promise<RosterResult> {
  const record = await getTrainee(env, discordId);
  if (!record) {
    return { ok: false, reason: `<@${discordId}> isn't on the trainee list. Add them with \`/coach add\` first.` };
  }
  const checked = applyEdit(record, edit);
  if (!checked.ok) return checked;

  const graduationPatch: Partial<TraineeRecord> = {};
  // Graduated, in the same save as the status, so a card can always follow.
  if (opts.stampGraduation && checked.patch.status === "graduated" && record.status !== "graduated") {
    graduationPatch.graduatedOn = now.toISOString();
  }
  // No longer graduated: their old card no longer stands, and a fresh
  // graduation gets a fresh one. A DM already sent stays recorded as sent.
  if (record.status === "graduated" && checked.patch.status && checked.patch.status !== "graduated") {
    Object.assign(graduationPatch, {
      graduatedOn: undefined,
      graduationCardChannelId: undefined,
      graduationCardMessageId: undefined,
    });
  }
  const written = await patchTrainee(env, discordId, {
    ...checked.patch,
    ...graduationPatch,
    updatedOn: now.toISOString(),
    updatedBy: coachId,
  });
  if (!written) return { ok: false, reason: "That record has just gone — try again." };
  return { ok: true, record: written };
}
