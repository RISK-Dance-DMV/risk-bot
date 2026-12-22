/**
 * Dances from before the bot, so Pick dancers' dance counts aren't all zero at
 * the start. Alina listed them in the Claude Doc "Past dances (last 6 months)
 * for dance counts" (Dec 22, 2026), with each dancer as their server name.
 * `/dance setup load_past_dances` matches the names to members and saves who
 * they are (`dance-past`); each dance stops counting 6 months after its month,
 * so this list needs no upkeep. Pure: the loading is in lineupFlow.ts.
 */

export interface PastDance {
  dance: string;
  /** YYYY-MM: the month it locked or filmed. */
  month: string;
  /** As written in the doc: server nickname, display name or @username. */
  names: string[];
}

export const PAST_DANCES: PastDance[] = [
  { dance: "La Vie en Rose", month: "2026-11", names: ["Alina", "jisoo", "mckennisorren", "Mimi", "Avi", "Carter:)", "clara", "effie", "Ivy", "laejha", "Seto Kaiba", "Nadia"] },
  { dance: "Mirotic", month: "2026-06", names: ["Alina", "Avi", "Huy", "Matthew", "Ro"] },
  { dance: "2.0", month: "2026-06", names: ["Alina", "Ashna Vayalil", "Avi", "Ro", "Ivy", "Mimi"] },
  { dance: "First", month: "2026-06", names: ["jisoo", "Ashna Vayalil", "Alina", "mckennisorren", "Lianna", "Seto Kaiba", "Tay", "DayDay"] },
  { dance: "NXDE", month: "2026-07", names: ["jisoo", "mckennisorren", "laejha", "Lianna", "DayDay"] },
  { dance: "TOP 5", month: "2026-08", names: ["Asha", "Huy", "jonah", "Lianna", "micaela"] },
  { dance: "Made My Night", month: "2026-09", names: ["Alina", "jisoo", "Avi", "Rai", "Tay"] },
  { dance: "Cliche", month: "2026-10", names: ["jisoo", "Mimi", "Lianna"] },
  { dance: "Odd Eye", month: "2026-11", names: ["jisoo", "Mimi", "Ashna Vayalil", "Ivy", "Lianna", "Tay", "Nadia"] },
  { dance: "GGWB", month: "2026-11", names: ["Alina", "jisoo", "mckennisorren", "Mimi", "Ashna Vayalil", "Avi", "Huy", "Lianna", "DayDay"] },
  { dance: "Hypnotize", month: "2026-12", names: ["jisoo", "Mimi", "Avi", "effie", "Ivy", "Lianna", "Tay"] },
  { dance: "Diamonds", month: "2026-11", names: ["sri", "Ashna Vayalil", "Avi", "Gabriel (Gary)", "Huy", "jonah", "Kim N", "Ro", "Seto Kaiba", "Tay", "DayDay"] },
];

/** What's saved after loading: each past dance with who was in it. */
export interface PastLoaded {
  loadedAt: string;
  dances: { dance: string; month: string; userIds: string[] }[];
}

export interface MemberLike {
  user?: { id: string; username?: string; global_name?: string | null; bot?: boolean };
  nick?: string | null;
}

/**
 * A name with emojis, symbols, spaces and capitals taken out, and fancy fonts
 * (𝓜𝓲𝓶𝓲, Ｍｉｍｉ) turned into plain letters: "Mimi 🌸" and "𝓜𝓲𝓶𝓲" are both "mimi".
 */
export function looseKey(s: string): string {
  return s.normalize("NFKC").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function memberKeys(m: MemberLike): string[] {
  return [m.nick, m.user?.global_name, m.user?.username].filter((v): v is string => !!v).map(looseKey).filter(Boolean);
}

export type NameMatch = { kind: "one"; userId: string } | { kind: "many"; userIds: string[] } | { kind: "none" };

/**
 * Who a written name is: someone whose nickname, display name or @username is
 * that name (loosely); else, for "Gabriel (Gary)", either part; else the only
 * member whose name starts with it, or with either part (3+ letters).
 */
export function matchName(name: string, members: MemberLike[]): NameMatch {
  const people = members.filter((m) => m.user?.id && !m.user.bot);
  const pick = (ids: string[]): NameMatch | null => {
    const unique = [...new Set(ids)];
    if (unique.length === 1) return { kind: "one", userId: unique[0]! };
    if (unique.length > 1) return { kind: "many", userIds: unique };
    return null;
  };
  const tries = [name, ...name.split(/[()]/).map((s) => s.trim()).filter((s) => s && s !== name)];
  for (const t of tries) {
    const k = looseKey(t);
    if (!k) continue;
    const hit = pick(people.filter((m) => memberKeys(m).includes(k)).map((m) => m.user!.id));
    if (hit) return hit;
  }
  for (const t of tries) {
    const k = looseKey(t);
    if (k.length < 3) continue;
    const hit = pick(people.filter((m) => memberKeys(m).some((mk) => mk.startsWith(k))).map((m) => m.user!.id));
    if (hit) return hit;
  }
  return { kind: "none" };
}

/** Matches every name; what didn't match (or matched several people) is listed for the directors. */
export function loadPast(
  list: PastDance[],
  members: MemberLike[],
  now: Date,
): { loaded: PastLoaded; unmatched: string[]; several: { dance: string; name: string; userIds: string[] }[] } {
  const unmatched: string[] = [];
  const several: { dance: string; name: string; userIds: string[] }[] = [];
  const dances = list.map((d) => {
    const userIds: string[] = [];
    for (const name of d.names) {
      const m = matchName(name, members);
      if (m.kind === "one") userIds.push(m.userId);
      else if (m.kind === "many") several.push({ dance: d.dance, name, userIds: m.userIds });
      else unmatched.push(`${name} (${d.dance})`);
    }
    return { dance: d.dance, month: d.month, userIds: [...new Set(userIds)] };
  });
  return { loaded: { loadedAt: now.toISOString(), dances }, unmatched, several };
}

/** The last moment of a YYYY-MM month, in UTC: a past dance counts from then for 6 months. */
export function monthEnd(month: string): number {
  const [y, m] = month.split("-").map(Number);
  return Date.UTC(y!, m!, 1) - 1;
}
