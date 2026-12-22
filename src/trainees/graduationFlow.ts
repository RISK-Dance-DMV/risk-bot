/**
 * Graduation (piece 7): marking someone graduated, the coaches' card, and
 * Review & send. The rules and wording are in graduation.ts.
 *
 * Roles change only when a coach sends, roles before the DM — the same order
 * an audition result uses, because congratulating someone whose role never
 * landed is the worse of the two failures. Every step can be retried: adding
 * and removing a role are safe to repeat, and the DM is stamped once sent.
 */
import { markSubunitDue } from "../activity/subunitsFlow";
import { oneSendAtATime, readBackStale, withRetry } from "../auditions/send";
import { getGraduateRoleId, getSubunitRoleId } from "../config/directors";
import { addRole, editMessage, postToChannelByName, removeRole, sendDirectMessage } from "../discord/rest";
import type { MessagePayload } from "../discord/types";
import type { Env } from "../env";
import { graduationCard, graduationDigest } from "./graduation";
import type { GraduatedBecause, TraineeRecord } from "./roster";
import { getTrainee, patchTrainee } from "./rosterFlow";

export type GraduationResult =
  | { ok: true; record: TraineeRecord; note?: string }
  | { ok: false; reason: string };

/**
 * Puts up the coaches' card for someone marked graduated, unless they have one.
 * One at a time per person, read fresh, so a double-tap or the morning check
 * landing alongside a coach's press doesn't post two. The card's ids are saved
 * with retries: KV refuses a second write to a record within about a second,
 * and this save follows the one that marked them graduated.
 */
export async function postGraduationCard(env: Env, discordId: string): Promise<TraineeRecord | null> {
  return oneSendAtATime(env, `grad-card:${discordId}`, null, async () => {
    const fresh = await getTrainee(env, discordId);
    if (!fresh || fresh.status !== "graduated" || fresh.graduationCardMessageId) return fresh;
    const posted = await postToChannelByName(env, env.GUILD_DANCE_ID, env.CH_COACHES_CONFIRMATION, graduationCard(fresh));
    return (
      (await withRetry(() =>
        patchTrainee(env, discordId, {
          graduationCardChannelId: posted.channelId,
          graduationCardMessageId: posted.id,
        }),
      )) ?? fresh
    );
  });
}

/**
 * Marks someone graduated (if they aren't already) and puts the card up for
 * coaches. A second press finds the card already there and says so.
 */
export async function graduate(
  env: Env,
  discordId: string,
  because: GraduatedBecause,
  coachId: string,
  now = new Date(),
): Promise<GraduationResult> {
  const record = await getTrainee(env, discordId);
  if (!record) return { ok: false, reason: `<@${discordId}> isn't on the trainee list.` };
  if (record.status === "quit") return { ok: false, reason: `<@${discordId}> is marked as having quit.` };
  if (record.status === "graduated" && record.graduationCardMessageId) {
    return { ok: false, reason: `<@${discordId}> has already graduated — their card is in #${env.CH_COACHES_CONFIRMATION}.` };
  }

  const marked =
    record.status === "graduated" && record.graduatedOn
      ? record
      : await withRetry(() =>
          patchTrainee(
            env,
            discordId,
            record.status === "graduated"
              ? { graduatedOn: now.toISOString() }
              : {
                  status: "graduated",
                  graduatedBecause: because,
                  graduatedOn: now.toISOString(),
                  keepTraining: undefined,
                  updatedOn: now.toISOString(),
                  updatedBy: coachId,
                },
          ),
        );
  if (!marked) return { ok: false, reason: "That record has just gone — try again." };
  const carded = await postGraduationCard(env, discordId);
  if (!carded?.graduationCardMessageId) {
    return { ok: false, reason: "Another press is putting their card up right now — it'll be there in a moment." };
  }
  return { ok: true, record: carded };
}

/** What Review & send opens on, or why it can't. */
export async function graduationToReview(
  env: Env,
  discordId: string,
): Promise<{ ok: true; record: TraineeRecord } | { ok: false; reason: string }> {
  const record = await getTrainee(env, discordId);
  if (!record) return { ok: false, reason: "That trainee is no longer on the list." };
  if (record.status !== "graduated") {
    return { ok: false, reason: `<@${discordId}> isn't marked graduated any more, so there's nothing to send.` };
  }
  if (record.graduationSentAt) return { ok: false, reason: "Their graduation message has already gone." };
  return { ok: true, record };
}

/**
 * The form's Send: roles, then the DM, as the coach left it. Refused if
 * anything about the graduation moved since the form opened.
 */
export async function sendGraduation(
  env: Env,
  discordId: string,
  body: string,
  readBack: string,
  coachId: string,
  now = new Date(),
): Promise<GraduationResult & { card?: MessagePayload }> {
  return oneSendAtATime(
    env,
    `grad:${discordId}`,
    { ok: false, reason: "That message is being sent right now." },
    async () => {
      const ready = await graduationToReview(env, discordId);
      if (!ready.ok) return ready;
      const record = ready.record;
      if (graduationDigest(record) !== readBack) {
        return { ok: false, reason: readBackStale("Their graduation", "Review & send") };
      }
      if (!body.trim()) return { ok: false, reason: "The message is empty — nothing was sent." };

      const [clubId, graduateId] = await Promise.all([getSubunitRoleId(env, "Clubs"), getGraduateRoleId(env)]);
      if (!clubId) {
        return {
          ok: false,
          reason: "The Club role isn't set up: `config:role.clubs` needs its ID. Nothing was sent.",
        };
      }
      if (!graduateId) {
        return {
          ok: false,
          reason: "The Graduate role isn't set up: `config:role.graduate` needs its ID from the community server. Nothing was sent.",
        };
      }

      // Roles first. Both are safe to repeat, so a retry after a failure redoes them.
      try {
        await addRole(env, env.GUILD_COMMUNITY_ID, discordId, graduateId);
      } catch (err) {
        return {
          ok: false,
          reason:
            `Couldn't give the Graduate role in the community server: ${err instanceof Error ? err.message : String(err)}. ` +
            "They may not be in that server, or the bot's role sits below Graduate. Nothing was sent.",
        };
      }
      try {
        await removeRole(env, env.GUILD_DANCE_ID, discordId, clubId);
      } catch (err) {
        return {
          ok: false,
          reason:
            `They have the Graduate role, but the Club role wouldn't come off: ${err instanceof Error ? err.message : String(err)}. ` +
            "Nothing was sent. Press Review & send again once it's fixed.",
        };
      }

      // The Member Directory's subunit column: Club off (blank if nothing else), written by the next morning's check
      // (behind subunit_sync; one KV write, never fails or slows the send).
      await markSubunitDue(env, discordId, true);

      // Nothing is saved between the roles and the DM: the save straight after
      // the DM must not be the second write to this record in a second.
      const delivered = await sendDirectMessage(env, discordId, { content: body, allowed_mentions: { parse: [] } });
      if (!delivered) {
        const rolesDone =
          (await withRetry(() => patchTrainee(env, discordId, { graduationRolesAt: now.toISOString() }))) ?? record;
        const card = graduationCard(
          rolesDone,
          "Their DMs are closed, or Discord refused part of the message, so it may not have gone. Tell them yourself, or press Review & send to try again.",
        );
        await redraw(env, rolesDone, card);
        return { ok: false, reason: "Roles done, but the DM didn't go — their DMs may be closed.", card };
      }

      // The DM has gone. From here nothing may report a failure, or a coach
      // would press again and they'd get it twice.
      let sent: TraineeRecord;
      try {
        sent =
          (await withRetry(() =>
            patchTrainee(env, discordId, {
              graduationSentAt: now.toISOString(),
              graduationSentBy: coachId,
              graduationRolesAt: now.toISOString(),
            }),
          )) ?? record;
      } catch (err) {
        console.error("graduation DM sent, but couldn't save that it was", discordId, err);
        return {
          ok: true,
          record,
          note: "The DM went, but the bot couldn't record it. Don't press Review & send again — the card may still show the button.",
        };
      }
      const card = graduationCard(sent);
      await redraw(env, sent, card);
      return { ok: true, record: sent, card };
    },
  );
}

async function redraw(env: Env, record: TraineeRecord, card: MessagePayload): Promise<void> {
  if (!record.graduationCardChannelId || !record.graduationCardMessageId) return;
  try {
    await editMessage(env, record.graduationCardChannelId, record.graduationCardMessageId, card);
  } catch (err) {
    console.error("couldn't redraw the graduation card", record.discordId, err);
  }
}
