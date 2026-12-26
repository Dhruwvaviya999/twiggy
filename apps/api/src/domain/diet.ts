export const DIETS = ['jain', 'veg', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];

type DishFacts = { vegType: string; jainFriendly: boolean };

/** Why this dish breaks the diet, or null. Unknown veg types are treated as non-veg. */
export function dietBlock(dish: DishFacts, diet: Diet): string | null {
  const kind = dish.vegType === 'veg' ? 'veg' : dish.vegType === 'egg' ? 'egg' : 'nonveg';
  if (diet === 'nonveg') return null;
  if (kind === 'nonveg') return `it is non-vegetarian and the diet is ${diet}`;
  if (diet === 'eggetarian') return null;
  if (kind === 'egg') return `it contains egg and the diet is ${diet}`;
  if (diet === 'jain' && !dish.jainFriendly) return 'it is not Jain-friendly';
  return null;
}

/** Each diet in DIETS is a subset of the next, so the stricter of two is the earlier one. */
export function stricterDiet(a: Diet, b: Diet | null | undefined): Diet {
  return b && DIETS.indexOf(b) < DIETS.indexOf(a) ? b : a;
}
