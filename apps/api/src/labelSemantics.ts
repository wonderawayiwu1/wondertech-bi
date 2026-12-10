/**
 * Guards against merging category labels that are spelled alike but MEAN different things.
 *
 * String similarity (edit distance, Jaro-Winkler) happily pairs "Darkness - lights unlit" with
 * "Darkness - lights lit", "Paid" with "Unpaid", "Wet" with "Dry road"… Merging such pairs corrupts the data, so
 * every fuzzy/typo merge must pass this check first. A pair is "semantically distinct" when, after aligning the
 * words, a differing word is the negation of the other (un-, in-, non-, dis-, im-, ir-, il-, not) or the two words
 * are a known opposite pair.
 */

const NEGATION_PREFIXES = ['un', 'in', 'non', 'dis', 'im', 'ir', 'il', 'not'];

const ANTONYMS: [string, string][] = [
  ['on', 'off'], ['yes', 'no'], ['open', 'closed'], ['high', 'low'], ['wet', 'dry'], ['light', 'dark'],
  ['lit', 'unlit'], ['day', 'night'], ['daylight', 'darkness'], ['up', 'down'], ['in', 'out'], ['male', 'female'],
  ['left', 'right'], ['north', 'south'], ['east', 'west'], ['urban', 'rural'], ['major', 'minor'],
  ['inside', 'outside'], ['before', 'after'], ['over', 'under'], ['above', 'below'], ['min', 'max'],
  ['minimum', 'maximum'], ['start', 'end'], ['enabled', 'disabled'], ['active', 'inactive'], ['true', 'false'],
  ['positive', 'negative'], ['pass', 'fail'], ['passed', 'failed'], ['win', 'loss'], ['won', 'lost'],
  ['buy', 'sell'], ['debit', 'credit'], ['income', 'expense'], ['import', 'export'], ['inbound', 'outbound'],
  ['upper', 'lower'], ['first', 'last'], ['early', 'late'], ['new', 'used'], ['full', 'part'],
  ['approved', 'rejected'], ['accepted', 'declined'], ['present', 'absent'], ['internal', 'external'],
  ['private', 'public'], ['domestic', 'international'], ['single', 'dual'], ['single', 'double'],
  ['fine', 'raining'], ['fatal', 'slight'], ['serious', 'slight'],
  ['increase', 'decrease'], ['gain', 'loss'], ['profit', 'loss'], ['arrival', 'departure'],
  ['married', 'single'], ['employed', 'unemployed'], ['primary', 'secondary'], ['morning', 'evening']
];
const ANTONYM_SET = new Set(ANTONYMS.flatMap(([a, b]) => [`${a}|${b}`, `${b}|${a}`]));

const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

function wordsAreOpposite(a: string, b: string): boolean {
  if (a === b) return false;
  if (ANTONYM_SET.has(`${a}|${b}`)) return true;
  for (const p of NEGATION_PREFIXES) {
    if (a === p + b || b === p + a) return true;
  }
  return false;
}

/** True when two labels differ by a negation or an opposite word, so they must never be merged as a typo. */
export function areSemanticallyDistinctLabels(x: string, y: string): boolean {
  const a = words(x);
  const b = words(y);
  if (a.length === 0 || b.length === 0) return false;
  if (a.join(' ') === b.join(' ')) return false;
  // Words present in only one of the labels (multiset difference), compared pairwise.
  const onlyA = a.filter((w) => !b.includes(w));
  const onlyB = b.filter((w) => !a.includes(w));
  for (const wa of onlyA) for (const wb of onlyB) if (wordsAreOpposite(wa, wb)) return true;
  // "lights unlit" vs "lights": the extra word itself is a negation of nothing — also treat a standalone negator as distinct.
  if ((onlyA.length === 0 || onlyB.length === 0) && [...onlyA, ...onlyB].some((w) => ['not', 'no', 'non', 'un', 'without'].includes(w))) return true;
  // Different numbers ("50cc" vs "125cc", "Phase 1" vs "Phase 2") are different things.
  const numsA = (x.match(/\d+(\.\d+)?/g) || []).join(',');
  const numsB = (y.match(/\d+(\.\d+)?/g) || []).join(',');
  if (numsA !== numsB) return true;
  return false;
}
