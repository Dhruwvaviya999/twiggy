import { allergenBlock } from '../domain/allergens.ts';
import { dietBlock, stricterDiet, type Diet } from '../domain/diet.ts';
import type { User } from '../users/users.service.ts';

/** Limits stated for this order. They can only tighten the profile, never loosen it. */
export type Stated = { avoidAllergens: string[]; diet: Diet | null };
export type Rules = { diet: Diet; avoid: string[] };

export const rulesFor = (user: Pick<User, 'diet' | 'allergens'>, stated?: Stated): Rules => ({
  diet: stricterDiet(user.diet, stated?.diet),
  avoid: [...new Set([...user.allergens, ...(stated?.avoidAllergens ?? [])])].sort(),
});

/** Limits left over from an abandoned request stop counting once the cart has been empty for this long. */
const STALE_MS = 30 * 60_000;
export const isStale = (cartIsEmpty: boolean, updatedAt: Date, now: Date) => cartIsEmpty && now.getTime() - updatedAt.getTime() > STALE_MS;

/** The one function that decides whether a dish is allowed. Search, menu, cart, preview and order all call it. */
export function blockReason(dish: { name: string; vegType: string; jainFriendly: boolean; allergens: string[] | null }, rules: Rules): string | null {
  return allergenBlock(dish, rules.avoid) ?? dietBlock(dish, rules.diet);
}
