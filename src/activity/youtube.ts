/**
 * M&M credit from RISK's YouTube descriptions (Alina, Dec 22): the crew lines
 * (Videography, Editing, Social Media) name who did the M&M work, usually by
 * first name. Pure rules only; reading the channel goes through Apps Script.
 *
 * A name counts only when it fits exactly one linked Member Directory row.
 * Anything else is asked of the directors once, never guessed.
 */
import { looseKey } from "../dances/pastDances";
import type { DirectoryRow } from "./clock";

export interface Video {
  id: string;
  title: string;
  publishedAt: string;
  description: string;
}

export interface CrewName {
  role: string;
  name: string;
}

/** The crew line labels, as the descriptions write them. */
const ROLES: [RegExp, string][] = [
  [/^(videograph(y|er|ers)?|film(ed|ing|er|ers)?|filmed\s+by|camera)$/i, "Videography"],
  [/^(edit(ing|ed|or|ors|s)?|edited\s+by)$/i, "Editing"],
  [/^(social\s*media\w*|socials)$/i, "Social Media"],
];

function roleOf(label: string): string | null {
  const l = label.replace(/[^\p{L}\s]/gu, " ").replace(/\s+/g, " ").trim();
  for (const [re, role] of ROLES) if (re.test(l)) return role;
  return null;
}

/**
 * Crew lines in a description. RISK writes the label on its own line and the
 * names under it, each after an emoji:
 *
 *   Videography:
 *   📸 Nomar
 *
 *   Social Media:
 *   📱 Alina & Tess
 *
 * "Editing: Ana, Leo" on one line works too. Names run until a blank line or
 * the next label. Handles in brackets and "@ig" handles are dropped.
 */
export function parseCrew(description: string): CrewName[] {
  const out: CrewName[] = [];
  let role: string | null = null;
  const names = (text: string) => {
    for (const part of text.replace(/&amp;/gi, "&").split(/,|&|\/|\band\b|\+/i)) {
      const name = part
        .replace(/\([^)]*\)/g, " ")
        .replace(/@\S+/g, " ")
        .replace(/[^\p{L}\p{N}'’ .-]/gu, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (name && /\p{L}/u.test(name) && name.length <= 40) out.push({ role: role!, name });
    }
  };
  for (const raw of description.split(/\r?\n/)) {
    const line = raw.replace(/^[^\p{L}]+/u, "").trim();
    if (!line) {
      role = null;
      continue;
    }
    const m = /^([\p{L} ]{3,25}?)\s*(?::|\bby\b|[-–—|])\s*(.*)$/iu.exec(line);
    const labelled = m ? roleOf(m[1]!) : roleOf(line);
    if (labelled) {
      role = labelled;
      const rest = m ? m[2]!.replace(/^by\s+/i, "").trim() : "";
      if (rest) names(rest);
      continue;
    }
    if (role) {
      // A line under a label: names, unless it reads as a sentence, a link, a cast line or the footer.
      if (line.split(/\s+/).length > 6 || /:\/\/| as |^led by|^(members|instagram|tiktok|apply|we do not|would you)\b/i.test(line)) {
        role = null;
        continue;
      }
      names(line);
    }
  }
  return out;
}

/**
 * Who a crew name is: the linked Directory rows whose full Name, or first
 * word of it, is that name (capitals, accents and punctuation ignored).
 */
export function crewCandidates(name: string, linked: { userId: string; row: DirectoryRow }[]): string[] {
  const k = looseKey(name);
  if (!k) return [];
  return [...new Set(linked.filter(({ row }) => nameFits(k, row)).map((l) => l.userId))];
}

function nameFits(key: string, row: DirectoryRow): boolean {
  return looseKey(row.name) === key || looseKey(row.name.trim().split(/\s+/)[0] ?? "") === key;
}

/** Directory rows that fit a name but aren't linked to anyone: if any, a single linked fit is still a guess. */
export function unlinkedFits(name: string, rows: DirectoryRow[], linkedRows: Set<number>): number {
  const k = looseKey(name);
  return k ? rows.filter((r) => !linkedRows.has(r.row) && nameFits(k, r)).length : 0;
}

/** The key an unmatched name's answer is kept under, for every video. */
export function nameKey(name: string): string {
  return looseKey(name).slice(0, 40);
}

/** The key a director's answer is kept under: one name on one video. */
export function crewKey(videoId: string, name: string): string {
  return `${videoId}|${looseKey(name).slice(0, 40)}`;
}

/** "Primarily M&M" in the subunit column: on the clock without a dance role (Alina, Dec 22). */
export const isPrimarilyMM = (row: DirectoryRow | undefined) => !!row && /primarily\s*m\s*&\s*m/i.test(row.subunit);
