/**
 * The Member Directory's subunit column follows the Discord roles (Alina, Dec 22:
 * "roles should reflect accurately between directory and bot"). Pure.
 *
 * The column uses the sheet's own words, Heart, Spade, Club, Diamond, joined
 * with ", ". A person's existing order is kept and anything new goes at the
 * end. Rows with anything else in the cell ("Primarily M&M", "Here to help
 * with anything but dance") are left alone, and so are Floating rows and
 * anyone holding none of the four roles (removed, or never joined).
 */
import type { DirectoryRow } from "./clock";

export const SUBUNIT_COLUMN = "What subunit have you been admitted into?";
export type SubunitWord = "Heart" | "Spade" | "Club" | "Diamond" | "Graduate";
/** Role key (`config:role.<key>`) → the word the sheet uses. */
export const SUBUNIT_WORD: Record<string, SubunitWord> = { hearts: "Heart", spades: "Spade", clubs: "Club", diamonds: "Diamond" };
const ORDER: SubunitWord[] = ["Heart", "Spade", "Club", "Diamond", "Graduate"];
/**
 * "Graduate" isn't a dance-server role (it's in the community server): the bot
 * adds it when it graduates someone, and otherwise always keeps it.
 */
const STICKY: SubunitWord[] = ["Graduate"];

function wordFor(token: string): SubunitWord | null {
  const t = token.trim().toLowerCase().replace(/s$/, "");
  return ORDER.find((w) => w.toLowerCase() === t) ?? null;
}

/** The cell's subunits, in its order, or null if it holds anything else. */
export function parseSubunits(cell: string): SubunitWord[] | null {
  const tokens = cell.split(",").map((t) => t.trim()).filter(Boolean);
  const words: SubunitWord[] = [];
  for (const t of tokens) {
    const w = wordFor(t);
    if (!w) return null;
    if (!words.includes(w)) words.push(w);
  }
  return words;
}

/**
 * What the cell should say for the roles held, or null to leave it as it is.
 * `graduated`: the bot has just graduated them (Club off, Graduate on).
 */
export function wantedSubunits(row: Pick<DirectoryRow, "subunit" | "status">, heldRoles: SubunitWord[], graduated = false): string | null {
  if (/floating/i.test(row.status)) return null;
  const held = graduated ? [...heldRoles.filter((w) => w !== "Club"), "Graduate" as const] : heldRoles;
  if (!held.length) return null;
  const now = parseSubunits(row.subunit);
  if (!now) return null;
  const keep = now.filter((w) => held.includes(w) || STICKY.includes(w));
  const add = ORDER.filter((w) => held.includes(w) && !keep.includes(w));
  const want = [...keep, ...add];
  if (want.length === now.length && want.every((w, i) => w === now[i])) return null;
  return want.join(", ");
}
