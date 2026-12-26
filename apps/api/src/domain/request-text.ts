import { resolveAllergen } from './allergens.ts';
import type { Diet } from './diet.ts';

/**
 * Reads limits from the user's own words, so they hold even when the model forgets to pass them on.
 * Everything here can only tighten a rule, so when a phrase is unclear it leans towards avoiding too much.
 */

// ---- Allergens ----

/** `gap` is what stands before the word: nothing, a list separator, or the end of a clause. */
type Word = { w: string; start: number; end: number; gap: '' | 'comma' | 'and' | 'stop' };

function read(text: string): Word[] {
  const out: Word[] = [];
  let last = 0, and = false;
  for (const m of text.toLowerCase().replace(/’/g, "'").matchAll(/[\p{L}\p{M}\p{N}']+/gu)) {
    const between = text.slice(last, m.index);
    last = m.index + m[0].length;
    const joins = /[&/+]/.test(between);
    if (['and', 'or', 'nor', 'aur', 'ya', 'और', 'या'].includes(m[0])) { and = true; if (out.length && /[.;!?\n]/.test(between)) and = false; continue; }
    const gap = !out.length ? 'stop' : /[.;!?\n]/.test(between) ? 'stop' : and || joins ? 'and' : /,/.test(between) ? 'comma' : '';
    out.push({ w: m[0], start: m.index, end: last, gap });
    and = false;
  }
  return out;
}

const set = (s: string) => new Set(s.split(' '));
const NOT = set("no not don't dont doesn't doesnt can't cant cannot never won't shouldn't isn't aren't without avoid");
const CONSUME = set('eat eats have take tolerate want handle consume digest add include put use drink');
const FILL = set('any all the no some of kind kinds type types to with from a an containing');
/** "No paneer tikka, egg curry please": in a list, a word followed by one of these is a dish, not an allergen. */
const DISH = set('fried rice biryani curry masala tikka chicken manchurian noodles roll rolls bhurji naan roti dosa omelette omelet sandwich burger pizza paratha pulao korma makhani kebab kabab soup salad cake shake puri pav cheela sabzi');
/** Not something one is allergic to, in "allergic to X". */
const NOTHING = set('anything nothing none food foods it that this them these those everything certain few many is are was');
/** Other common allergies. Restaurants do not declare them, so they block everything, as they do in a profile. */
const UNTRACKED = set('sesame til mustard sarson coconut nariyal corn maize mushroom mushrooms garlic onion onions tomato tomatoes chickpea chickpeas besan lentil lentils kiwi banana celery lupin sulphite sulphites sulfites msg strawberry strawberries chicken mutton meat spinach brinjal pepper');

type Avoid = { start: number; end: number; keys: string[] };

function avoids(text: string): Avoid[] {
  const t = read(text), out: Avoid[] = [];
  /** The longest allergen name starting (or, with `back`, ending) at word i. */
  const at = (i: number, back = false) => {
    for (let n = 3; n > 0; n--) {
      const from = back ? i - n + 1 : i, ws = t.slice(Math.max(from, 0), from + n);
      if (from < 0 || ws.length < n || ws.slice(1).some((x) => x.gap)) continue;
      const keys = resolveAllergen(ws.map((x) => x.w).join(' '));
      if (keys) return { from, to: from + n, keys };
    }
    return null;
  };
  /** "... peanuts, dairy, or soy": reads a list that starts at word i. */
  const listFrom = (cue: number, i: number, allergy: boolean) => {
    const keys: string[] = [];
    let end = i;
    for (let first = true; i < t.length; first = false) {
      if (!first && t[i]!.gap !== 'and' && t[i]!.gap !== 'comma') break;
      if (first && t[i]!.gap && t[i]!.gap !== 'and') break;
      while (t[i + 1] && !t[i + 1]!.gap && FILL.has(t[i]!.w)) i++;
      const m = at(i), next = t[m ? m.to : i + 1];
      if (m && (first || !next || next.gap || !DISH.has(next.w))) { keys.push(...m.keys); i = m.to; end = i; } else if (m) break;
      else if (allergy && (first ? !NOTHING.has(t[i]!.w) : UNTRACKED.has(t[i]!.w) && !DISH.has(next?.gap === '' ? next.w : ''))) { keys.push(t[i]!.w.replace(/(?<=[^s])s$/, '')); end = ++i; }
      else if (next && next.gap && next.gap !== 'stop') i++; // "no onion, garlic or milk"
      else break;
      while (t[i] && !t[i]!.gap && ['products', 'product', 'items', 'stuff', 'sauce', 'allergy', 'allergies'].includes(t[i]!.w)) i++;
    }
    if (keys.length) out.push({ start: t[cue]!.start, end: t[Math.max(end, i) - 1]!.end, keys });
  };
  /** "egg and dairy free": reads a list that ends at word i. */
  const listBefore = (i: number, cue: number) => {
    const keys: string[] = [];
    let start = i, and = false;
    for (let m = at(i, true); m; m = at(m.from - 1, true)) {
      if (keys.length && !(t[m.from]!.gap || /^(no|any|with|to|have|having|am|is)$/.test(t[m.from - 1]?.w ?? ''))) break;
      keys.push(...m.keys); start = m.from;
      const gap = t[m.from]!.gap;
      if (gap === 'and') and = true; else if (gap !== 'comma' || !and) break;
    }
    if (keys.length) out.push({ start: t[start]!.start, end: t[cue]!.end, keys });
  };

  t.forEach(({ w, gap }, i) => {
    const next = t[i + 1], prev = gap ? undefined : t[i - 1];
    const follows = next && (!next.gap || next.gap === 'and');
    if (/^(celiac|coeliac|celiacs|coeliacs)$/.test(w)) out.push({ start: t[i]!.start, end: t[i]!.end, keys: ['gluten'] });
    if (w === 'vegan' && !NOT.has(prev?.w ?? '')) out.push({ start: t[i]!.start, end: t[i]!.end, keys: ['dairy', 'egg'] });
    if (/.less$/.test(w)) { const keys = resolveAllergen(w.slice(0, -4)); if (keys) out.push({ start: t[i]!.start, end: t[i]!.end, keys }); }

    // Words before the allergen
    if (/^(no|without|avoid|avoiding|except|excluding|exclude|skip)$/.test(w) && follows) listFrom(i, i + 1, false);
    if (/^(bina|बिना)$/.test(w) && follows && !/^(ke|के)$/.test(prev?.w ?? '')) listFrom(i, i + 1, false);
    if (CONSUME.has(w) && prev && (NOT.has(prev.w) || (NOT.has(t[i - 2]?.w ?? '') && !prev.gap)) && follows) listFrom(i, i + 1, false);
    if (/^(allergic|allergy|allergies|intolerant|intolerance|react)$/.test(w) && next && next.gap !== 'stop' && !NOT.has(prev?.w ?? '')) {
      const linked = !next.gap && /^(to|of|with|from|are|is|include|includes)$/.test(next.w);
      if (linked) { if (t[i + 2]) listFrom(i, i + 2, true); } else if (at(i + 1)) listFrom(i, i + 1, false);
    }
    // Words after the allergen
    if (!prev) return;
    if (/^(free|allergy|allergies|allergic|intolerant|intolerance|एलर्जी)$/.test(w)) listBefore(/^(se|ki|ka|se|से|की)$/.test(prev.w) ? i - 2 : i - 1, i);
    if (/^(bina|बिना)$/.test(w) && /^(ke|के)$/.test(prev.w)) listBefore(i - 2, i);
    if (/^(nahi|nahin|nai|nhi|mat|नहीं|मत)$/.test(w) && next && !next.gap && /^(kha|chahiye|chaiye|dal|daal|le|pasand|खा|चाहिए|डाल)/.test(next.w)) listBefore(i - 1, i + 1);
  });
  return out;
}

/** Allergens the user rules out in plain text: "no peanuts", "gluten free", "allergic to milk and soy". */
export const statedAllergens = (text: string): string[] => [...new Set(avoids(text).flatMap((a) => a.keys))].sort();

/** The text without those phrases, so that "without dairy" does not search for dairy. */
export const withoutAvoidPhrases = (text: string) =>
  avoids(text).sort((a, b) => b.start - a.start).reduce((t, a) => `${t.slice(0, a.start)} ${t.slice(a.end)}`, text);

// ---- Budget ----

const UNITS: Record<string, number> = {
  a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, che: 6, saat: 7, aath: 8, nau: 9, das: 10, dedh: 1.5, dhai: 2.5, dhaai: 2.5,
};
/** "2k", "1,500", "three hundred" and "teen sau" become plain digits. */
const HINDI: [RegExp, string][] = [
  [/रुपये|रुपए|रुपया|रूपये|रु\.?/g, ' rupees '], [/के (?:अंदर|अन्दर|भीतर)/g, ' ke andar '], [/के नीचे|से नीचे/g, ' ke neeche '], [/से कम/g, ' se kam '],
  [/से (?:ज्यादा|ज़्यादा) (?:नहीं|मत)/g, ' se zyada nahi '], [/तक(?=\s|$)/g, ' tak '], [/बजट/g, ' budget '], [/सौ(?=\s|$)/g, 'sau'], [/हज़ार|हजार/g, 'hazaar'],
  [/एक (?=sau|hazaar)/g, 'ek '], [/दो (?=sau|hazaar)/g, 'do '], [/तीन (?=sau|hazaar)/g, 'teen '], [/चार (?=sau|hazaar)/g, 'char '], [/(?:पांच|पाँच) (?=sau|hazaar)/g, 'paanch '],
];
const fromHindi = (text: string) => HINDI.reduce((t, [re, to]) => t.replace(re, to), text.replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966))).replace(/\s+/g, ' ');
const digits = (text: string) => (/[\u0900-\u097F]/.test(text) ? fromHindi(text) : text).toLowerCase().replace(/’/g, "'").replace(/(\d),(?=\d{2,3}\b)/g, '$1')
  .replace(/\b(\d+(?:\.\d+)?)\s*k\b/g, (_, n: string) => String(Math.round(Number(n) * 1000)))
  .replace(new RegExp(String.raw`\b(${Object.keys(UNITS).join('|')})\s+(hundred|sau|thousand|hazaar|hazar)\b`, 'g'),
    (_, n: string, unit: string) => String(UNITS[n]! * (/^(hundred|sau)$/.test(unit) ? 100 : 1000)));

const RS = String.raw`(?:rs\b\.?|inr\b|₹|rupees?\b|rupaye\b|rupay\b|rupaiye\b|bucks\b|\/-)`;
const NOT_MONEY = String.raw`(?!\s*(?:min|minutes?|mins|hours?|hrs?|km|kms|people|persons|guests|pm|am|%|k?cal|calories|grams?|g|pieces?|plates?|items?|dishes|orders?|stars?)\b)(?!\s*%|:|\d|\.\d)`;
const N = String.raw`(${RS}\s*)?(\d{2,7})\b${NOT_MONEY}(\s*${RS})?`;
const BUDGET = [
  new RegExp(String.raw`\b(?:under|below|within|less than|upto|up to|max(?:imum)?|at most|(?:not?|nothing|never|don't|dont|do not|shouldn't|should not|can't|cannot)\s+(?:\w+\s+){0,2}?(?:more than|over|above|beyond|exceed|cross)|(?:budget|limit)(?:\s+(?:is|of|to))?|go to|raise it to|only have|have only|(?:just|only) got)\s*:?\s*(?:of\s+)?${N}`, 'g'),
  new RegExp(String.raw`${N}\s*(?:max(?:imum)?\b|or (?:less|below|under)\b|ke (?:andar|under|neeche|niche|bhitar)\b|se (?:kam|neeche|niche)\b|se (?:zyada|jyada|upar) (?:nahi|nahin|mat|na)\b|tak\b|(?:ka )?budget\b|only\b)`, 'g'),
];

/** A total budget the user states: "under 300", "₹500 max", "300 ke andar". Per-item limits are not totals. The last one counts. */
export function statedBudget(text: string): number | null {
  const t = digits(text);
  let best: { at: number; n: number } | null = null;
  for (const p of BUDGET) {
    for (const m of t.matchAll(p)) {
      const n = Number(m[2]), marked = !!(m[1] || m[3]);
      if (!marked && n < 50) continue; // "up to 20 idlis", "arrives within 25"
      if (/^\s*(?:each|per |a piece|apiece|a plate|a dish|\/ ?(?:plate|person|head|dish))/.test(t.slice(m.index + m[0].length))) continue;
      if (!best || m.index > best.at) best = { at: m.index, n };
    }
  }
  return best?.n ?? null;
}

/** Rupee amounts in a text: "₹1,544", "Rs 544", "544 rupees". */
export const amountsIn = (text: string) => [...digits(text).matchAll(new RegExp(String.raw`(${RS}\s*)?\b(\d+)\b(\s*${RS})?`, 'g'))]
  .filter((m) => m[1] || m[3]).map((m) => Number(m[2]));

/** "544 is fine", "544 chalega": the user accepts an amount in their own words. */
export const acceptedAmount = (text: string): number | null => {
  const m = new RegExp(String.raw`${N}\s*(?:is\s+)?(?:fine|ok|okay|alright|acceptable|works|chalega|theek|thik)\b`).exec(digits(text));
  return m && !/\b(no|not|nahi|nahin|isn't|don't)\b/.test(text.toLowerCase()) ? Number(m[2]) : null;
};

/** Whether the text says anything that could be a limit in money. Used to tell a missed budget from an invented one. */
export const hintsAtMoney = (text: string) => /\d{2}|\b(budget|limit|hundred|thousand|sau|hazaar|hazar|rupees|rupaye)\b/i.test(digits(text));

// ---- Diet ----

const VEG = String.raw`(?:veg|vegg?ie|vegetarian|vegan|shakahari|शाकाहारी)`;
const MEAT = String.raw`(?:meat|non[\s-]?veg(?:etarian)?|maas|gosht)`;

/** A diet the user states. Used only to tighten the profile. */
export function statedDiet(text: string): Diet | null {
  const t = text.toLowerCase().replace(/’/g, "'");
  const noMeat = new RegExp(String.raw`\b(?:no|without|avoid|(?:don't|dont|do not|doesn't|can't|cannot|never)\s+(?:eat|have|want|take))\s+(?:any\s+)?${MEAT}\b|\b${MEAT}\s+(?:nahi|nahin|nai|nhi|mat)\b`).test(t);
  const eggsFine = /\b(eggetarian|veg(etarian)? (but|and|plus|with) eggs?|eggs? (is|are) (also |too )?(ok|okay|fine))\b/.test(t);
  if (/\bjain\b/.test(t) && !/\b(not|non|isn't|no longer)[\s-]+(a\s+)?jain\b|\b(is|are) (it|this|that|these|they) jain\b/.test(t)) return 'jain';
  if (eggsFine && (noMeat || !/\b(chicken|mutton|fish|prawns?|keema|meat|non[\s-]?veg)\b/.test(t))) return 'eggetarian';
  if (new RegExp(String.raw`\b(?:not|non|isn't|no longer)[\s-]+(?:a\s+)?${VEG}\b`).test(t) && !noMeat) return null;
  // "My wife is vegetarian but I want butter chicken": someone else's diet, not this order's
  if (new RegExp(String.raw`\b(?:wife|husband|friend|mother|mom|father|dad|sister|brother|he|she|they)\b[^.]*\b${VEG}\b[^.]*\bbut\s+(?:i|me|for me)\b`).test(t)) return null;
  if (new RegExp(String.raw`\b(?:vegetarian|vegan|pure veg|shakahari|(?:i am|i'm|im|we are|we're|only|strictly|just|sirf|main|mai|hum) (?:pure )?veg|veg (?:only|hi|hun|hu|hoon|hain))\b|शाकाहारी`).test(t)) return 'veg';
  return noMeat ? 'eggetarian' : null; // eggs were not ruled out
}
