/**
 * Edit dance (flag `dance_deposit_edit`): reads what the rules need, and saves
 * a change with everything that follows from it. Rules and messages are in
 * danceEdit.ts (and depositEdit.ts for the deposit).
 */
import { getDirectorIds, isDirector } from "../config/directors";
import { editMessage, postMessage, postToChannelByName, renameChannel } from "../discord/rest";
import type { Env } from "../env";
import { deadlinePassed, signupPostPayload, type DanceRecord } from "./dance";
import { getCast, getDanceSettings, getJobMarks, getLineup, listSignups, putJobMarks, refreshDance, savePostedDance } from "./danceFlow";
import { changeLines, editRefusal, editedThreadPayload, renamedDirectorsPayload, type EditRole, type EditState } from "./danceEdit";
import { depositChangedDirectorsPayload } from "./depositEdit";
import { leaderIds } from "./lineup";
import { creditUsed } from "./moneyFlow";
import { waitingPaymentsFor } from "./venmoFlow";
import { baselineDance } from "./when2danceFlow";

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
 * Saves the edited dance, then: the sign-up post, the job marks a moved deadline
 * resets, the thread names after a rename, the dump-post list, when2dance's first
 * look, a note in the leader thread (and #member-deposits for a deposit or a
 * rename), then the card and panel. The caller has checked the rules just before.
 * Returns the lines saying what changed (none: nothing was saved).
 */
export async function saveEdit(env: Env, dance: DanceRecord, next: DanceRecord, by: string, now = new Date()): Promise<{ lines: string[]; problems: string[] }> {
  const lines = changeLines(dance, next);
  if (!lines.length) return { lines, problems: [] };
  // Marked first, so another change in the next 90 seconds waits even if this one fails halfway.
  await env.KV.put(editedKey(dance.id), JSON.stringify({ at: now.toISOString(), by }), { expirationTtl: 24 * 3600 });
  const saved = await savePostedDance(env, next);
  const problems: string[] = [];
  const tryTo = async (what: string, run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (err) {
      problems.push(`${what} (${err instanceof Error ? err.message : String(err)}).`);
    }
  };

  // A moved deadline: the morning job's marks follow it.
  if (dance.deadline !== saved.deadline) {
    await tryTo("Couldn't update the morning reminders", async () => {
      const marks = { ...(await getJobMarks(env, dance.id)) };
      if (saved.deadline > dance.deadline) {
        // Later: the day-before reminder and the deadline tag go out again on the new dates.
        delete marks.remindedAt;
        delete marks.deadlineTaggedAt;
      }
      if (deadlinePassed(saved, now)) marks.postClosedAt ??= now.toISOString();
      else delete marks.postClosedAt;
      await putJobMarks(env, dance.id, marks);
    });
  }
  const postChanged = dance.name !== saved.name || dance.artist !== saved.artist || dance.deadline !== saved.deadline || dance.startsOn !== saved.startsOn || dance.endsOn !== saved.endsOn;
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
  // The panel's "reacted but not signed up" list reads the new post.
  if ((dance.dumpUrl ?? "") !== (saved.dumpUrl ?? "")) await env.KV.delete(`dance-dumpreact:${dance.id}`).catch(() => {});
  // when2dance switched on, or new dates: the bot looks at every tab first, so (with
  // when2dance_any_highlight off) only highlights made from now on tick. Tabs it has
  // already looked at keep their first look; days new to them are taken as they are.
  if (!saved.noWhen2dance && (dance.noWhen2dance || dance.startsOn !== saved.startsOn || dance.endsOn !== saved.endsOn)) {
    await baselineDance(env, saved, now);
  }

  if (saved.threadId) await tryTo("Couldn't post in the leader thread", () => postMessage(env, saved.threadId!, editedThreadPayload(saved, lines, by)));
  if (dance.deposit !== saved.deposit) {
    await tryTo("Couldn't tell the directors in #member-deposits. Let them know yourself", () =>
      postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_MEMBER_DEPOSITS, depositChangedDirectorsPayload(saved, dance.deposit, saved.deposit, by)),
    );
  }
  if (dance.name !== saved.name) {
    await tryTo("Couldn't tell the directors in #member-deposits. Let them know yourself", () =>
      postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_MEMBER_DEPOSITS, renamedDirectorsPayload(saved, dance.name, saved.name, by)),
    );
  }
  await refreshDance(env, saved, {}, now);
  return { lines, problems };
}

/** What whoever saved it sees. */
export function savedReply(dance: Pick<DanceRecord, "name">, res: { lines: string[]; problems: string[] }): string {
  if (!res.lines.length) return `Nothing changed in **${dance.name}**.`;
  return [`✅ Saved. **${dance.name}** now has:`, ...res.lines.map((l) => `• ${l}`), "-# The card, control panel and sign-up post show it.", ...res.problems.map((p) => `⚠️ ${p}`)].join("\n");
}
