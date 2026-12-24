/**
 * Edit dance (flag `dance_deposit_edit`): reads what the rules need, and saves
 * a change with everything that follows from it. Rules and messages are in
 * danceEdit.ts (and depositEdit.ts for the deposit).
 */
import { getDirectorIds, isDirector } from "../config/directors";
import { editMessage, postMessage, postToChannelByName, renameChannel } from "../discord/rest";
import type { Env } from "../env";
import { deadlinePassed, signupPostPayload, type DanceRecord } from "./dance";
import type { SignupRecord } from "./dance";
import { clearDates, getCast, getDanceSettings, getJobMarks, getLineup, keepAskedDeposit, listSignups, markW2dRescan, putJobMarks, refreshDance, savePostedDance } from "./danceFlow";
import { changeLines, editRefusal, editedThreadPayload, recheckPayload, renamedDirectorsPayload, type EditRole, type EditState } from "./danceEdit";
import { askedCents, paidCents } from "./money";
import { depositChangedDirectorsPayload } from "./depositEdit";
import { leaderIds } from "./lineup";
import { creditUsed } from "./moneyFlow";
import { waitingPaymentsFor } from "./venmoFlow";

/** When a dance was last edited, so the next change waits for reads to catch up (and never writes over it). */
const editedKey = (danceId: string) => `dance-edited:${danceId}`;

/** What the rules need about this dance and this person. */
export async function editContext(env: Env, dance: DanceRecord, userId: string, now = new Date()): Promise<{ role: EditRole; state: EditState }> {
  const [directorIds, lineup, cast, views, waiting, changed] = await Promise.all([
    getDirectorIds(env),
    getLineup(env, dance.id),
    getCast(env, dance.id),
    listSignups(env, dance.id),
    waitingPaymentsFor(env, dance.id),
    env.KV.get(editedKey(dance.id), "json") as Promise<{ at: string } | null>,
  ]);
  const used: Record<string, number> = {};
  for (const v of views) {
    const c = await creditUsed(env, dance.id, v.signup.userId);
    if (c) used[v.signup.userId] = c;
  }
  return {
    role: { leader: leaderIds(dance).includes(userId), director: isDirector(directorIds, userId) },
    state: {
      channel: !!lineup?.channel,
      locked: !!cast?.locked,
      cancelled: !!cast?.cancelled,
      views,
      creditUsed: used,
      waitingVenmo: waiting.length,
      ...(changed ? { changedAt: changed.at } : {}),
      now,
    },
  };
}

/** Why this person can't edit this dance now (null if they can), and how many have signed up. */
export async function editCheck(env: Env, dance: DanceRecord, userId: string, now = new Date()): Promise<{ refusal: string | null; signedUp: number }> {
  const { role, state } = await editContext(env, dance, userId, now);
  return { refusal: editRefusal(dance, role, state), signedUp: state.views.length };
}

/**
 * Saves the edited dance, then (Alina, Dec 24):
 * - deposit: every payment keeps the deposit it was for; #member-deposits lists who owes more.
 * - deadline: the sign-up post only.
 * - dates, or when2dance switched on: ticks come off, the check reads every tab afresh,
 *   and whoever had filled it in is tagged in the sign-up thread to recheck.
 * - dump post: the panel's lists read the new one.
 * - name: thread names, a note for directors (Venmo) and the booking sheet.
 * Then a note in the leader thread, and the card and panel. The caller checked the rules.
 */
export async function saveEdit(env: Env, dance: DanceRecord, next: DanceRecord, by: string, now = new Date()): Promise<{ lines: string[]; problems: string[] }> {
  const lines = changeLines(dance, next);
  if (!lines.length) return { lines, problems: [] };
  // Marked first, so another change in the next 90 seconds waits even if this one fails halfway.
  await env.KV.put(editedKey(dance.id), JSON.stringify({ at: now.toISOString(), by }), { expirationTtl: 24 * 3600 });
  const problems: string[] = [];
  const tryTo = async (what: string, run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (err) {
      problems.push(`${what} (${err instanceof Error ? err.message : String(err)}).`);
    }
  };

  // Before the new deposit is saved: what everyone paid stays what it was for.
  let paidNote: { owe: { userId: string; cents: number }[]; over: number } | undefined;
  if (dance.deposit !== next.deposit) {
    const before = dance.deposit * 100;
    const after = next.deposit * 100;
    const owe: { userId: string; cents: number }[] = [];
    let over = 0;
    for (const v of await listSignups(env, dance.id)) {
      const kept = await keepAskedDeposit(env, v, before);
      if (!kept.receipt && !kept.signup.paid) continue;
      const paid = kept.receipt ? paidCents(kept, after, await creditUsed(env, dance.id, v.signup.userId)) : askedCents(kept, after);
      if (paid < after) owe.push({ userId: v.signup.userId, cents: after - paid });
      else if (paid > after) over++;
    }
    paidNote = { owe, over };
  }

  const saved = await savePostedDance(env, dance.deposit !== next.deposit ? { ...next, depositEdited: true } : next);
  const datesMoved = dance.startsOn !== saved.startsOn || dance.endsOn !== saved.endsOn;
  const w2dOn = !!dance.noWhen2dance && !saved.noWhen2dance;

  // A moved deadline: the sign-up post says whether it has passed. Nobody is tagged again.
  if (dance.deadline !== saved.deadline) {
    await tryTo("Couldn't update the sign-up post's deadline", async () => {
      const marks = { ...(await getJobMarks(env, dance.id)) };
      if (deadlinePassed(saved, now)) marks.postClosedAt ??= now.toISOString();
      else delete marks.postClosedAt;
      await putJobMarks(env, dance.id, marks);
    });
  }
  const postChanged = dance.name !== saved.name || dance.artist !== saved.artist || dance.deadline !== saved.deadline || datesMoved;
  if (postChanged && saved.signupPost) {
    const post = saved.signupPost;
    await tryTo("Couldn't update the sign-up post", async () => {
      const [settings, marks] = await Promise.all([getDanceSettings(env), getJobMarks(env, dance.id)]);
      await editMessage(env, post.channelId, post.messageId, signupPostPayload(saved, settings.when2danceUrl, { closed: deadlinePassed(saved, now) || (dance.deadline === saved.deadline && !!marks.postClosedAt) }));
    });
  }
  if (dance.name !== saved.name) {
    if (saved.threadId) await tryTo("Couldn't rename the leader thread", () => renameChannel(env, saved.threadId!, `${saved.name} · leader thread`));
    if (saved.signupPost?.threadId) await tryTo("Couldn't rename the sign-up thread", () => renameChannel(env, saved.signupPost!.threadId!, `${saved.name} sign-ups`));
  }
  // The panel's dump-post lists read the new post.
  if ((dance.dumpUrl ?? "") !== (saved.dumpUrl ?? "")) await env.KV.delete(`dance-dumpreact:${dance.id}`).catch(() => {});

  // New dates, or when2dance switched on: the check decides again for everyone.
  let fresh: SignupRecord[] | undefined;
  if (!saved.noWhen2dance && (datesMoved || w2dOn)) {
    await tryTo("Couldn't start the when2dance recheck", async () => {
      await markW2dRescan(env, dance.id, now);
      const ticked = (await listSignups(env, dance.id)).filter((v) => v.signup.datesAt);
      for (const v of ticked) await clearDates(env, dance.id, v.signup.userId);
      fresh = ticked.map((v) => {
        const { datesAt: _d, ...rest } = v.signup;
        return rest;
      });
      const recheck = recheckPayload(saved, ticked.map((v) => v.signup.userId), datesMoved ? "dates" : "on");
      if (recheck) {
        const where = saved.signupPost?.threadId ?? saved.signupPost?.channelId;
        if (!where) throw new Error("the dance has no sign-up post");
        await postMessage(env, where, recheck);
      }
    });
  }

  if (saved.threadId) await tryTo("Couldn't post in the leader thread", () => postMessage(env, saved.threadId!, editedThreadPayload(saved, lines, by, dance.name !== saved.name ? dance.name : undefined)));
  if (paidNote) {
    await tryTo("Couldn't tell the directors in #member-deposits. Let them know yourself", () =>
      postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_MEMBER_DEPOSITS, depositChangedDirectorsPayload(saved, dance.deposit, saved.deposit, by, paidNote)),
    );
  }
  if (dance.name !== saved.name) {
    await tryTo("Couldn't tell the directors in #member-deposits. Let them know yourself", () =>
      postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_MEMBER_DEPOSITS, renamedDirectorsPayload(saved, dance.name, saved.name, by)),
    );
  }
  await refreshDance(env, saved, fresh ? { signups: fresh } : {}, now);
  return { lines, problems };
}

/** What whoever saved it sees. */
export function savedReply(dance: Pick<DanceRecord, "name">, res: { lines: string[]; problems: string[] }): string {
  if (!res.lines.length) return `Nothing changed in **${dance.name}**.`;
  return [`✅ Saved. **${dance.name}** now has:`, ...res.lines.map((l) => `• ${l}`), "-# The card, control panel and sign-up post show it.", ...res.problems.map((p) => `⚠️ ${p}`)].join("\n");
}
