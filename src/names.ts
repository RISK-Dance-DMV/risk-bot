/**
 * One way to compare names typed by people: a Venmo payer, a YouTube crew
 * line, a when2dance tab, a booking-sheet row, a past dance's cast list.
 * Lower-case letters and digits only, accents dropped and look-alike
 * characters folded, so "José Kim", "jose-kim" and "ＪＯＳＥ ＫＩＭ" all match.
 */
export function looseKey(s: string): string {
  return s.normalize("NFKC").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}
