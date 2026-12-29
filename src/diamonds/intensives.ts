/**
 * Reminds the Diamonds directors to book the next intensive (flag
 * `diamonds_intensive_reminder`, `/director diamonds config
 * intensive_reminder_switched_on`).
 *
 * Intensives are every other month, early in odd months (Jan, Mar, May, Jul,
 * Sep, Nov), and the directors book the studio and guest teacher themselves.
 * About six weeks ahead, on the 15th of the odd month before, this posts once
 * in #directors-bot-confirmation and pings whoever holds the Diamonds Director
 * role (Alina, Dec 28). The bot keeps no record of intensives: it only picks
 * the moment, the same way the group piece review does.
 *
 * Its own flag rather than `diamonds`: intensives run whether or not the
 * audition is switched on.
 */
import { isEnabled } from "../config/flags";
import { getDiamondsJudgeIds } from "../config/directors";
import { dueOccurrence, type YearlyDay } from "../config/yearly";
import { postToChannelByName } from "../discord/rest";
import type { Env } from "../env";

/** The 15th of every odd month (0-based months 0, 2, … 10). */
export const REMINDER_DAYS: readonly YearlyDay[] = [0, 2, 4, 6, 8, 10].map((month) => ({ month, day: 15 }));

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** The intensive a reminder posted on `occurrence` ("2027-01") is for: two months on. Pure. */
export function intensiveMonth(occurrence: string): string {
  const month = Number(occurrence.slice(5, 7)) - 1;
  return MONTHS[(month + 2) % 12]!;
}

/** The post. Pure. */
export function intensiveReminderText(occurrence: string, pingIds: readonly string[]): string {
  const pings = pingIds.map((id) => `<@${id}>`).join(" ");
  return [
    `💎 ${pings ? `${pings} ` : ""}**The ${intensiveMonth(occurrence)} intensive is about 6 weeks away. Time to book it.**`,
    "Book the studio and confirm the guest teacher, then tell the Diamonds the date.",
  ].join("\n");
}

export interface IntensiveReminderResult {
  skipped?: "flag_off";
  /** The occurrence posted, as "2027-01". Absent when nothing was due or it went out already. */
  reminded?: string;
}

const KEY_PREFIX = "diamonds:intensive-reminder";

export async function runIntensiveReminder(env: Env, now = new Date()): Promise<IntensiveReminderResult> {
  if (!(await isEnabled(env, "diamonds_intensive_reminder"))) return { skipped: "flag_off" };

  const occurrence = dueOccurrence(REMINDER_DAYS, now);
  if (!occurrence) return {};
  const key = `${KEY_PREFIX}:${occurrence}`;
  if (await env.KV.get(key)) return {};

  // The Diamonds Director role's holders, as the 15-minute copy keeps them
  // (needs `director_roles` on). The role itself lives in the dance server and
  // this channel in the community server, so a role mention wouldn't ping.
  const pingIds = (await getDiamondsJudgeIds(env)) ?? [];
  // Throws on failure, so the daily batch reports it and tomorrow tries again;
  // marked done only once it's posted.
  await postToChannelByName(env, env.GUILD_COMMUNITY_ID, env.CH_DIRECTORS_CONFIRMATION, {
    content: intensiveReminderText(occurrence, pingIds),
    allowed_mentions: { parse: [], users: [...pingIds] },
  });
  await env.KV.put(key, now.toISOString());
  return { reminded: occurrence };
}
