import { normalizeAllergens, TRACKED } from './allergens.ts';
import type { Diet } from './diet.ts';

const known = (words: string) => normalizeAllergens(words.split(/\s*(?:,|\/|\bor\b|\band\b|\bnor\b|&)\s*/i))
  .filter((a) => (TRACKED as readonly string[]).includes(a) || a === 'fish');

const LIST = String.raw`([a-z]+(?: nuts?| fish| milk)?(?:\s*(?:,|/|\bor\b|\band\b|\bnor\b|&)\s*(?:no |any )?[a-z]+(?: nuts?| fish)?)*)`;
const AVOID = [
  new RegExp(String.raw`\b(?:no|without|avoid|avoiding|except|not any|free of|bina)\s+(?:any\s+)?${LIST}`, 'gi'),
  new RegExp(String.raw`\ballerg(?:ic|y)\s+(?:to|of|with|from)\s+(?:any\s+)?${LIST}`, 'gi'),
  /\b([a-z]+(?: nuts?)?)[\s-]+(?:free|allergy)\b/gi,
  /\b([a-z]+)\s+(?:se allergy|nahi khata|nahi khati|nahin khata|nahin khati|mat dalna)\b/gi,
];

/** Allergens the user rules out in plain text: "no peanuts", "gluten free", "allergic to milk and soy". */
export function statedAllergens(text: string): string[] {
  const out = new Set<string>();
  for (const re of AVOID) for (const m of text.matchAll(re)) for (const a of known(m[1]!.replace(/\b(no|any)\s+/gi, ''))) out.add(a);
  return [...out].sort();
}
export const withoutAvoidPhrases = (text: string) =>
  AVOID.reduce((t, re) => t.replace(re, (whole, words: string) => (known(words.replace(/\b(no|any)\s+/gi, '')).length ? ' ' : whole)), text);

/** A total budget the user states: "under 300", "₹500 max", "300 ke andar". Per-item limits are not totals. */
export function statedBudget(text: string): number | null {
  const t = text.toLowerCase().replace(/(\d),(?=\d{3}\b)/g, '$1');
  const money = String.raw`(?:rs\.?|inr|₹|rupees)?\s*(\d{2,6})(?!\s*(?:min|minute|mins|km|kms|people|persons|pm|am|%|\d|:))\b`;
  const patterns = [
    new RegExp(String.raw`\b(?:under|below|within|less than|upto|up to|max(?:imum)?|at most|not more than|no more than|budget(?: is| of| to|:)?|go to|raise it to)\s*(?:of\s+)?${money}`),
    new RegExp(String.raw`${money}\s*(?:rs|rupees|bucks|/-)?\s*(?:max\b|or less|ke andar|se kam|ke under|tak\b|budget|ka budget)`),
  ];
  for (const p of patterns) {
    const m = p.exec(t);
    if (!m) continue;
    const after = t.slice(m.index + m[0].length, m.index + m[0].length + 24);
    if (/^\s*(?:rs|rupees|bucks|\/-)?\s*(?:each|per |a piece|apiece|a plate|\/ ?(?:plate|person|head))/.test(after)) continue;
    return Number(m[1]);
  }
  return null;
}

/** A diet the user states. Used only to tighten the profile. */
export function statedDiet(text: string): Diet | null {
  const t = text.toLowerCase();
  if (/\b(not|non|isn'?t|no longer)[\s-]+(a\s+)?(jain|veg|vegetarian|vegan)\b/.test(t)) return null;
  if (/\bjain\b/.test(t)) return 'jain';
  if (/\b(eggetarian|veg(etarian)? (but|and|plus|with) eggs?|eggs? (is|are) (ok|okay|fine))\b/.test(t)) return 'eggetarian';
  if (/\b(vegetarian|pure veg|shakahari|(i am|i'm|im|only|strictly) veg)\b/.test(t)) return 'veg';
  return null;
}
