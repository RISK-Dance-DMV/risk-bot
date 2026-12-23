/**
 * `/activity` (directors) and `/status` (anyone): the activity clock, part 9a.
 *
 *   /activity list    directors: everyone on the clock, from the last morning's run
 *   /activity link    directors: which Member Directory row is someone's
 *   /activity setup   directors: the switch, the Directory link, the Diamond role, run now
 *   /status         anyone: their own line
 */
import { DIRCELLS_KEY, type DirCells } from "./directoryCells";
import { readDirectory } from "../appsScript";
import { subcommandOf } from "../commands/options";
import { getDirectorIds, isDirector } from "../config/directors";
import { isEnabled } from "../config/flags";
import { ephemeral, json } from "../discord/respond";
import { editOriginalResponse, followUp, listGuildMembers } from "../discord/rest";
import { splitContent } from "../discord/split";
import { InteractionResponseType, MessageFlags, type Interaction } from "../discord/types";
import type { Env } from "../env";
import { majorsListText, statusText } from "./clock";
import { askedFor, mayUpdate, setAsked, syncSubunit } from "./subunitsFlow";
import { stopRemoval } from "./removalFlow";
import { listTrainees } from "../trainees/rosterFlow";
import { INACTIVE_CHANNEL_KEY, INACTIVE_ROLE_KEY, REMOVAL_MONTHS_KEY, inactiveChannelCheck, pauseFromHeadsUp, removalMonths } from "./stepsFlow";
import type { MemberLike } from "../dances/pastDances";
import { CLOCK_ROLES, DIRECTORY_URL_KEY, YT_CHANNEL_KEY, answerCrew, answerCrewName, forgetCrewName, clockRoles, getDirectoryUrl, getSnapshot, linkFromSuggestion, linkMember, rowChoices, runClockMorning } from "./clockFlow";

const OFF = "The activity clock is switched off. A director can turn it on with `/activity setup switched_on:true`.";

function deferred(): Response {
  return json({ type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE, data: { flags: MessageFlags.EPHEMERAL } });
}

const errText = (err: unknown) => `That didn't go through: ${err instanceof Error ? err.message : String(err)}`;

/** Sends a long reply as the deferred answer plus ephemeral follow-ups. */
async function answer(env: Env, interaction: Interaction, text: string): Promise<void> {
  const [first, ...rest] = splitContent(text);
  await editOriginalResponse(env, interaction.application_id, interaction.token, { content: first ?? "", allowed_mentions: { parse: [] } });
  for (const part of rest) await followUp(env, interaction.application_id, interaction.token, { content: part, flags: MessageFlags.EPHEMERAL, allowed_mentions: { parse: [] } });
}

export async function handleStatusCommand(env: Env, interaction: Interaction): Promise<Response> {
  const userId = (interaction.member?.user ?? interaction.user)?.id;
  if (!userId) return json(ephemeral("Couldn't tell who ran that."));
  if (!(await isEnabled(env, "activity_clock"))) return json(ephemeral("The activity clock isn't switched on yet."));
  const snap = await getSnapshot(env);
  const reply = ephemeral(statusText(snap?.lines.find((l) => l.userId === userId), snap?.at, !!snap?.paused?.some((p) => p.userId === userId)));
  return json({ ...reply, data: { ...reply.data, allowed_mentions: { parse: [] } } });
}

export async function handleMajorsAutocomplete(env: Env, interaction: Interaction): Promise<Response> {
  if (!isDirector(await getDirectorIds(env), (interaction.member?.user ?? interaction.user)?.id)) {
    return json({ type: InteractionResponseType.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT, data: { choices: [] } });
  }
  const sub = interaction.data?.options?.[0] as { options?: { name: string; value?: unknown; focused?: boolean }[] } | undefined;
  const focused = sub?.options?.find((o) => o.focused);
  const choices = focused?.name === "row" ? await rowChoices(env, String(focused.value ?? "")) : [];
  return json({ type: InteractionResponseType.APPLICATION_COMMAND_AUTOCOMPLETE_RESULT, data: { choices } });
}

export async function handleMajorsCommand(env: Env, interaction: Interaction, ctx: ExecutionContext): Promise<Response> {
  const userId = (interaction.member?.user ?? interaction.user)?.id;
  if (!isDirector(await getDirectorIds(env), userId)) return json(ephemeral("`/activity` is for directors."));
  const sub = subcommandOf(interaction);

  if (sub?.name === "list") {
    if (!(await isEnabled(env, "activity_clock"))) return json(ephemeral(OFF));
    const snap = await getSnapshot(env);
    if (!snap) return json(ephemeral("The clock hasn't been worked out yet. Run `/activity setup run_now:true`, or wait for the morning."));
    ctx.waitUntil(answer(env, interaction, majorsListText(snap)).catch((err) => console.error("majors list failed", err)));
    return deferred();
  }

  if (sub?.name === "link") {
    if (!(await isEnabled(env, "activity_clock"))) return json(ephemeral(OFF));
    const member = sub.options.get("member");
    const row = sub.options.get("row");
    if (!member || !row) return json(ephemeral("Pick the member and their row."));
    ctx.waitUntil(
      (async () => {
        try {
          const out = await linkMember(env, member, row);
          await answer(env, interaction, out.ok ? out.message : out.reason);
        } catch (err) {
          await answer(env, interaction, errText(err)).catch(() => {});
        }
      })(),
    );
    return deferred();
  }

  if (sub?.name === "setup") {
    const o = sub.options;
    const link = o.get("directory_link");
    if (link && !/^https:\/\/docs\.google\.com\/spreadsheets\//.test(link)) return json(ephemeral("The Member Directory link should be a Google Sheets link (https://docs.google.com/spreadsheets/…)."));
    ctx.waitUntil(
      (async () => {
        // What the header says depends on what's on: removal kicks people, so it's never called "watch only" then.
        // Each switch as it stands after this command: just given wins, since a flag read straight after its write can be old.
        const stepsOn = o.has("steps_switched_on") ? o.get("steps_switched_on") === "true" : await isEnabled(env, "activity_steps");
        const removalOn = o.has("removal_switched_on") ? o.get("removal_switched_on") === "true" : await isEnabled(env, "activity_removal");
        const lines: string[] = [
          stepsOn && removalOn
            ? "**Activity clock setup** (⚠️ removal is on: people past the deadline are removed from the dance server after the directors' 3-day list.)"
            : stepsOn
              ? "**Activity clock setup** (inactive steps are on: heads-ups, pings and the Inactive role. Nobody is removed.)"
              : "**Activity clock setup** (watch only: nobody is messaged, given a role or removed.)",
        ];
        try {
          if (link) await env.KV.put(DIRECTORY_URL_KEY, link);
          if (o.has("switched_on")) await env.KV.put("config:features.activity_clock", o.get("switched_on") === "true" ? "true" : "false");
          if (o.has("youtube_switched_on")) await env.KV.put("config:features.activity_youtube", o.get("youtube_switched_on") === "true" ? "true" : "false");
          if (o.has("w2d_column_switched_on")) await env.KV.put("config:features.directory_cells", o.get("w2d_column_switched_on") === "true" ? "true" : "false");
          if (o.has("removal_switched_on")) await env.KV.put("config:features.activity_removal", o.get("removal_switched_on") === "true" ? "true" : "false");
          if (o.has("subunits_switched_on")) await env.KV.put("config:features.subunit_sync", o.get("subunits_switched_on") === "true" ? "true" : "false");
          if (o.has("steps_switched_on")) await env.KV.put("config:features.activity_steps", o.get("steps_switched_on") === "true" ? "true" : "false");
          const inactiveRole = o.get("inactive_role");
          if (inactiveRole) await env.KV.put(INACTIVE_ROLE_KEY, inactiveRole);
          // A picked channel arrives as its id; the id is saved, so a renamed or decorated channel still works.
          const inactiveChannel = o.get("inactive_channel")?.trim().replace(/^<#(\d+)>$/, "$1").replace(/^#/, "");
          if (inactiveChannel) await env.KV.put(INACTIVE_CHANNEL_KEY, inactiveChannel);
          const removal = o.get("removal_months");
          if (removal) await env.KV.put(REMOVAL_MONTHS_KEY, removal);
          const forget = o.get("youtube_forget")?.trim();
          if (forget) {
            lines.push(
              (await forgetCrewName(env, forget))
                ? `✅ Forgot the answer for the crew name "${forget}". It will be asked again after the next morning's read.`
                : `There was no answer saved for the crew name "${forget}". It will be asked about if a video names it and nobody fits.`,
            );
          }
          const channel = o.get("youtube_channel")?.trim();
          // "own" goes back to the Apps Script account's own channel.
          if (channel) await (/^own$/i.test(channel) ? env.KV.delete(YT_CHANNEL_KEY) : env.KV.put(YT_CHANNEL_KEY, channel));
          const on = o.has("switched_on") ? o.get("switched_on") === "true" : await isEnabled(env, "activity_clock");
          lines.push(on ? "✅ Switched on: it runs each morning." : "⚠️ Switched off. Turn it on with `switched_on:true`.");
          const roles = await clockRoles(env);
          for (const r of CLOCK_ROLES) {
            const id = roles.on[r];
            lines.push(id ? `✅ ${r[0]!.toUpperCase()}${r.slice(1)} role: <@&${id}>.` : `⚠️ The ${r} role isn't set${r === "diamonds" ? ": set it with `/director diamonds config diamond_role:` in #diamonds-bot" : ` (\`config:role.${r}\`)`}, so nobody is on the clock through it.`);
          }
          const yt = o.has("youtube_switched_on") ? o.get("youtube_switched_on") === "true" : await isEnabled(env, "activity_youtube");
          const ytChannel = (await env.KV.get(YT_CHANNEL_KEY))?.trim();
          lines.push(
            yt
              ? `✅ M&M from YouTube is on (${ytChannel ? ytChannel : "the Apps Script account's own channel"}): crew lines count, and Primarily M&M rows are on the clock.`
              : "M&M from YouTube is off. Turn it on with `youtube_switched_on:true`.",
          );
          lines.push(
            removalOn && !stepsOn
              ? "⚠️ Removal is switched on but does nothing until the inactive steps are on too (`steps_switched_on:true`)."
              : removalOn
              ? "✅ Removal is on: a 3-day list with Stop in #directors-bot-confirmation, then a kick from the dance server on the date. Clubs at 3 unexcused misses get the Inactive role and a ping first. The bot needs Kick Members, with its role above members' roles."
              : "Removal is off. Turn it on with `removal_switched_on:true` (needs the inactive steps on too).",
          );
          const cellsOn = o.has("w2d_column_switched_on") ? o.get("w2d_column_switched_on") === "true" : await isEnabled(env, "directory_cells");
          const cells = cellsOn ? ((await env.KV.get(DIRCELLS_KEY, "json")) as DirCells | null) : null;
          lines.push(
            !cellsOn
              ? "The Directory's when2dance column is off: the bot keeps tabs to itself. Turn on with `w2d_column_switched_on:true` (paste the new Code.gs first)."
              : !cells
                ? "✅ The Directory's when2dance column is on. It's read from the next morning's run."
                : `✅ The Directory's when2dance column is on (${Object.keys(cells.users).length} linked rows, read ${cells.at.slice(0, 10)}).${cells.has.w2d ? "" : ' ⚠️ No "when2dance" column found (or Code.gs is older: paste the new one).'}`,
          );
          const subOn = o.has("subunits_switched_on") ? o.get("subunits_switched_on") === "true" : await isEnabled(env, "subunit_sync");
          lines.push(
            subOn
              ? "✅ Subunit sync is on: the bot updates the Directory's subunit column when it changes a role, and asks in #directors-bot-confirmation about any other difference."
              : "Subunit sync is off. Turn it on with `subunits_switched_on:true` (paste the new Code.gs first).",
          );
          const inactiveId = (await env.KV.get(INACTIVE_ROLE_KEY))?.trim() || null;
          const months = await removalMonths(env);
          lines.push(
            stepsOn
              ? `✅ Inactive steps are on: heads-up in #directors-bot-confirmation, pings 3 days later, deadline the 1st of the month someone reaches ${months} months.`
              : "Inactive steps (heads-up, pings, Inactive role) are off. Turn them on with `steps_switched_on:true`.",
          );
          lines.push(inactiveId ? `✅ Inactive role: <@&${inactiveId}>.` : "⚠️ The Inactive role isn't set: use `inactive_role:`.");
          try {
            lines.push(await inactiveChannelCheck(env, Object.values(roles.on).filter((v): v is string => !!v), inactiveId));
          } catch (err) {
            lines.push(`⚠️ Couldn't check #inactive-members: ${err instanceof Error ? err.message : String(err)}`);
          }
          lines.push(roles.coach ? `✅ Coaches (<@&${roles.coach}>) and directors are left off the clock.` : "⚠️ The Coach role isn't set (`config:role.coach`), so coaches would be on the clock.");
          const url = await getDirectoryUrl(env);
          if (!url) lines.push("⚠️ No Member Directory link yet: use `directory_link:`.");
          else {
            try {
              const dir = await readDirectory(env, url);
              const linked = dir.rows.filter((r) => r.discord.trim()).length;
              lines.push(`✅ Member Directory: read ${dir.rows.length} rows from the "${dir.tab}" tab; ${linked} have a Discord cell filled in.`);
            } catch (err) {
              lines.push(`⚠️ Couldn't read the Member Directory: ${err instanceof Error ? err.message : String(err)}. Paste the latest Code.gs into Apps Script and redeploy.`);
            }
          }
          if (o.get("run_now") === "true") {
            const r = await runClockMorning(env);
            lines.push(
              r.skipped
                ? `⚠️ Didn't run: ${r.skipped}.`
                : `✅ Ran now: ${r.onClock} people on the clock, ${r.wrote} cells filled in the Directory${r.skippedWrites ? ` (${r.skippedWrites} skipped because someone had just changed them)` : ""}, ${r.notLinked} not linked. See \`/activity list\`.`,
            );
          }
        } catch (err) {
          lines.push(errText(err));
        }
        await answer(env, interaction, lines.join("\n")).catch((err) => console.error("majors setup failed", err));
      })(),
    );
    return deferred();
  }

  return json(ephemeral("Unknown subcommand."));
}

/** A Link button on a new-member post in #directors-bot-confirmation: `majors|link|<userId>|<row>`. */
export function routeMajorsInteraction(env: Env, interaction: Interaction, ctx: ExecutionContext): Promise<Response> | null {
  const m = /^majors\|link\|(\d{1,25})\|(\d{1,6})$/.exec(interaction.data?.custom_id ?? "");
  if (!m) return null;
  return pressLink(env, interaction, ctx, m[1]!, Number(m[2]));
}

async function pressLink(env: Env, interaction: Interaction, ctx: ExecutionContext, memberId: string, rowNumber: number): Promise<Response> {
  const userId = (interaction.member?.user ?? interaction.user)?.id;
  if (!isDirector(await getDirectorIds(env), userId)) return json(ephemeral("Only directors can link members."));
  if (!(await isEnabled(env, "activity_clock"))) return json(ephemeral(OFF));
  const original = interaction.message?.content ?? "";
  ctx.waitUntil(
    (async () => {
      const res = await linkFromSuggestion(env, memberId, rowNumber);
      if (res.ok) {
        await editOriginalResponse(env, interaction.application_id, interaction.token, {
          content: `${original}\n✅ ${res.message} (by <@${userId}>)`,
          components: [],
          allowed_mentions: { parse: [] },
        });
      } else {
        await followUp(env, interaction.application_id, interaction.token, { content: res.reason, flags: MessageFlags.EPHEMERAL, allowed_mentions: { parse: [] } });
      }
    })().catch(async (err) => {
      console.error("majors link button failed", err);
      await followUp(env, interaction.application_id, interaction.token, { content: errText(err), flags: MessageFlags.EPHEMERAL }).catch(() => {});
    }),
  );
  return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
}

/**
 * A crew-name answer: `majors|yt|<userId or none>|<videoId>|<name key>` (one
 * video, several rows fit), or for a name nobody fits, `majors|ytn|<name key>`
 * (a member picker) and `majors|ytn-none|<name key>` (Not a member).
 */
export function routeCrewInteraction(env: Env, interaction: Interaction, ctx: ExecutionContext): Promise<Response> | null {
  const id = interaction.data?.custom_id ?? "";
  const m = /^majors\|yt\|(\d{1,25}|none)\|(.+)$/.exec(id);
  if (m) return pressCrew(env, interaction, ctx, m[1]!, m[2]!);
  const n = /^majors\|ytn(-none)?\|(.+)$/.exec(id);
  if (n) return pressCrewName(env, interaction, ctx, n[2]!, n[1] ? "none" : (interaction.data?.values?.[0] ?? ""));
  return null;
}

async function pressCrewName(env: Env, interaction: Interaction, ctx: ExecutionContext, key: string, pick: string): Promise<Response> {
  const userId = (interaction.member?.user ?? interaction.user)?.id;
  if (!isDirector(await getDirectorIds(env), userId)) return json(ephemeral("Only directors can answer this."));
  if (pick !== "none" && !/^\d{1,25}$/.test(pick)) return json(ephemeral("Pick a member first."));
  if (!(await isEnabled(env, "activity_clock"))) return json(ephemeral(OFF));
  const msg = interaction.message;
  // The other name in the same post keeps its picker and button.
  const keep = (msg?.components ?? []).filter((row) => !(row.components ?? []).some((c) => c.custom_id?.endsWith(`|${key}`)));
  ctx.waitUntil(
    (async () => {
      const saved = await answerCrewName(env, key, pick);
      const note = [
        `✅ **${saved.name}**: ${pick === "none" ? "not a member, so never counted" : `<@${pick}>, counted from the next morning for every video with this name`} (answered by <@${userId}>; undo with \`/activity setup youtube_forget:${saved.name}\`).`,
        ...(saved.onClock ? [] : [`⚠️ <@${pick}> isn't on the activity clock (no Heart, Spade, Club or Diamond role, or no linked Directory row), so nothing is written for them until they are.`]),
      ].join("\n");
      await editOriginalResponse(env, interaction.application_id, interaction.token, {
        content: `${msg?.content ?? ""}\n${note}`.slice(0, 2000),
        components: keep as unknown[],
        allowed_mentions: { parse: [] },
      });
    })().catch(async (err) => {
      console.error("majors crew-name answer failed", err);
      await followUp(env, interaction.application_id, interaction.token, { content: errText(err), flags: MessageFlags.EPHEMERAL }).catch(() => {});
    }),
  );
  return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
}

async function pressCrew(env: Env, interaction: Interaction, ctx: ExecutionContext, pick: string, key: string): Promise<Response> {
  const userId = (interaction.member?.user ?? interaction.user)?.id;
  if (!isDirector(await getDirectorIds(env), userId)) return json(ephemeral("Only directors can answer this."));
  const original = interaction.message?.content ?? "";
  ctx.waitUntil(
    (async () => {
      await answerCrew(env, key, pick);
      await editOriginalResponse(env, interaction.application_id, interaction.token, {
        content: `${original}\n✅ ${pick === "none" ? "Not any of them, so nobody gets credit for it" : `<@${pick}>: counts from the next morning`} (answered by <@${userId}>).`,
        components: [],
        allowed_mentions: { parse: [] },
      });
    })().catch(async (err) => {
      console.error("majors crew button failed", err);
      await followUp(env, interaction.application_id, interaction.token, { content: errText(err), flags: MessageFlags.EPHEMERAL }).catch(() => {});
    }),
  );
  return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
}

/** The heads-up's Pause button: `majors|pause|<userId>`. */
export function routePauseInteraction(env: Env, interaction: Interaction, ctx: ExecutionContext): Promise<Response> | null {
  const m = /^majors\|pause\|(\d{1,25})$/.exec(interaction.data?.custom_id ?? "");
  if (!m) return null;
  return pressPause(env, interaction, ctx, m[1]!);
}

async function pressPause(env: Env, interaction: Interaction, ctx: ExecutionContext, memberId: string): Promise<Response> {
  const userId = (interaction.member?.user ?? interaction.user)?.id;
  if (!isDirector(await getDirectorIds(env), userId)) return json(ephemeral("Only directors can pause someone."));
  if (!(await isEnabled(env, "activity_clock")) || !(await isEnabled(env, "activity_steps"))) return json(ephemeral("The inactive steps are switched off."));
  const url = await getDirectoryUrl(env);
  if (!url) return json(ephemeral("Set the Member Directory link first: `/activity setup directory_link:`."));
  const msg = interaction.message;
  ctx.waitUntil(
    (async () => {
      const members = (await listGuildMembers(env, env.GUILD_DANCE_ID)) as (MemberLike & { roles?: string[] })[];
      const res = await pauseFromHeadsUp(env, memberId, url, members);
      // On a removal list, Pause also stops the removal straight away, whatever the Directory write did.
      let held = "";
      if (await isEnabled(env, "activity_removal")) {
        const stop = await stopRemoval(env, memberId, userId!, await getSnapshot(env), await listTrainees(env));
        if (stop.ok) held = " They won't be removed this time.";
      }
      const rows = (msg?.components ?? [])
        .map((row) => ({
          ...row,
          components: (row.components ?? []).filter((c) => c.custom_id !== `majors|pause|${memberId}` && (!held || c.custom_id !== `majors|stop|${memberId}`)),
        }))
        .filter((row) => row.components.length);
      await editOriginalResponse(env, interaction.application_id, interaction.token, {
        content: (() => {
          const note = `\n⏸️ ${res.ok ? res.message : res.reason}${held} (by <@${userId}>)`;
          const base = msg?.content ?? "";
          // Keep the confirmation whole; trim the list above it if the post is full.
          return base.length + note.length <= 2000 ? base + note : `${base.slice(0, 1990 - note.length)}…${note}`;
        })(),
        components: rows as unknown[],
        allowed_mentions: { parse: [] },
      });
    })().catch(async (err) => {
      console.error("majors pause failed", err);
      await followUp(env, interaction.application_id, interaction.token, { content: errText(err), flags: MessageFlags.EPHEMERAL }).catch(() => {});
    }),
  );
  return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
}

/** The morning subunit check's button: `majors|sub|<userId>`. */
export function routeSubunitInteraction(env: Env, interaction: Interaction, ctx: ExecutionContext): Promise<Response> | null {
  const m = /^majors\|sub\|(\d{1,25})$/.exec(interaction.data?.custom_id ?? "");
  if (!m) return null;
  return pressSubunit(env, interaction, ctx, m[1]!);
}

async function pressSubunit(env: Env, interaction: Interaction, ctx: ExecutionContext, memberId: string): Promise<Response> {
  const userId = (interaction.member?.user ?? interaction.user)?.id;
  if (!(await mayUpdate(env, userId))) return json(ephemeral("Only directors can update the Directory."));
  const msg = interaction.message;
  ctx.waitUntil(
    (async () => {
      // Writes only what the post showed; if something moved, says so, and the next press writes the new value.
      const res = await syncSubunit(env, memberId, (await askedFor(env, memberId)) ?? undefined);
      if (!res.wrote && res.now) await setAsked(env, memberId, res.now);
      const note = res.wrote ? `✅ Row ${res.row}: **${res.from.trim() || "(blank)"}** → **${res.to}** (by <@${userId}>).` : `ℹ️ Nothing written: ${res.why}.`;
      await editOriginalResponse(env, interaction.application_id, interaction.token, {
        content: `${msg?.content ?? ""}\n${note}`.slice(0, 2000),
        components: res.wrote ? [] : ((msg?.components ?? []) as unknown[]),
        allowed_mentions: { parse: [] },
      });
    })().catch(async (err) => {
      console.error("subunit update failed", err);
      await followUp(env, interaction.application_id, interaction.token, { content: errText(err), flags: MessageFlags.EPHEMERAL }).catch(() => {});
    }),
  );
  return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
}

/** Stop on the removal list or the Clubs note: `majors|stop|<userId>`. */
export function routeStopInteraction(env: Env, interaction: Interaction, ctx: ExecutionContext): Promise<Response> | null {
  const m = /^majors\|stop\|(\d{1,25})$/.exec(interaction.data?.custom_id ?? "");
  if (!m) return null;
  return pressStop(env, interaction, ctx, m[1]!);
}

async function pressStop(env: Env, interaction: Interaction, ctx: ExecutionContext, memberId: string): Promise<Response> {
  const userId = (interaction.member?.user ?? interaction.user)?.id;
  if (!isDirector(await getDirectorIds(env), userId)) return json(ephemeral("Only directors can stop a removal."));
  const msg = interaction.message;
  ctx.waitUntil(
    (async () => {
      const res = await stopRemoval(env, memberId, userId!, await getSnapshot(env), await listTrainees(env));
      const note = res.ok ? `\n✋ ${res.message} (by <@${userId}>)` : `\nℹ️ ${res.reason} (pressed by <@${userId}>)`;
      const base = msg?.content ?? "";
      const rows = (msg?.components ?? [])
        .map((row) => ({ ...row, components: (row.components ?? []).filter((c) => !String(c.custom_id ?? "").endsWith(`|${memberId}`)) }))
        .filter((row) => row.components.length);
      await editOriginalResponse(env, interaction.application_id, interaction.token, {
        content: base.length + note.length <= 2000 ? base + note : `${base.slice(0, 1990 - note.length)}…${note}`,
        components: rows as unknown[],
        allowed_mentions: { parse: [] },
      });
    })().catch(async (err) => {
      console.error("removal stop failed", err);
      await followUp(env, interaction.application_id, interaction.token, { content: errText(err), flags: MessageFlags.EPHEMERAL }).catch(() => {});
    }),
  );
  return json({ type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE });
}
