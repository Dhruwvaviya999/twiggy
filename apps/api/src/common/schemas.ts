import { z } from 'zod';
import { DIETS } from '../domain/diet.ts';
import { CITIES, parseCity } from '../domain/geo.ts';

export const city = z.string().max(40).transform((s, ctx) => {
  const c = parseCity(s);
  if (!c) { ctx.addIssue({ code: 'custom', message: `must be one of ${Object.keys(CITIES).join(', ')}` }); return z.NEVER; }
  return c;
});
/** An entry we cannot read, such as an emoji, is refused. Dropping it would lose an allergy. */
export const allergens = z.array(z.string().max(40).refine((s) => !s.trim() || /\p{L}/u.test(s), 'write the allergen as a word')).max(20);
export const budget = z.number().int().min(1).max(1_000_000).nullish();
/** Limits a user can state for one order. */
export const Limits = { budget: z.number().int().positive().max(1_000_000).optional(), avoid_allergens: allergens.optional(), diet: z.enum(DIETS).optional() };
