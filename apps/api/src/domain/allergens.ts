/** Allergen labels the dataset uses. */
export const TRACKED = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'] as const;
type Tracked = (typeof TRACKED)[number];

const SYNONYMS: Record<Tracked | 'fish', string[]> = {
  peanut: ['peanut', 'groundnut', 'ground nut', 'moongphali', 'moongfali', 'mungphali', 'mungfali', 'monkey nut', 'peanut butter', 'peanut oil', 'मूंगफली', 'मुंगफली', 'पीनट'],
  tree_nut: ['tree nut', 'treenut', 'cashew', 'cashew nut', 'kaju', 'काजू', 'बादाम', 'अखरोट', 'पिस्ता', 'almond', 'badam', 'pistachio', 'pista', 'walnut', 'akhrot', 'hazelnut', 'pecan', 'macadamia', 'brazil nut', 'dry fruit'],
  dairy: ['dairy', 'milk', 'lactose', 'cheese', 'butter', 'ghee', 'curd', 'yogurt', 'yoghurt', 'cream', 'paneer', 'casein', 'whey', 'doodh', 'milk product', 'dahi', 'buttermilk', 'chaas', 'chaach', 'lassi', 'malai', 'makhan', 'khoya', 'mawa', 'दूध', 'दही', 'पनीर', 'घी', 'डेयरी', 'मिल्क', 'चीज', 'मक्खन', 'मलाई', 'लैक्टोज'],
  gluten: ['gluten', 'wheat', 'maida', 'barley', 'rye', 'semolina', 'atta', 'celiac', 'coeliac', 'bread', 'roti', 'suji', 'rava', 'गेहूं', 'मैदा', 'ग्लूटेन', 'सूजी', 'आटा'],
  soy: ['soy', 'soya', 'soybean', 'soyabean', 'soy sauce', 'tofu', 'सोया', 'सोयाबीन'],
  egg: ['egg', 'anda', 'ande', 'egg white', 'egg yolk', 'mayo', 'mayonnaise', 'अंडा', 'अंडे', 'एग'],
  shellfish: ['shellfish', 'shell fish', 'prawn', 'shrimp', 'crab', 'lobster', 'crustacean', 'mollusc', 'mollusk', 'jhinga', 'oyster', 'squid', 'clam', 'mussel', 'झींगा', 'झींगे', 'केकड़ा'],
  fish: ['fish', 'finfish', 'machli', 'machhli', 'मछली'],
};
/** One word that covers several labels. */
const GROUPS: Record<string, string[]> = { nut: ['peanut', 'tree_nut'], नट: ['peanut', 'tree_nut'], नट्स: ['peanut', 'tree_nut'], seafood: ['shellfish', 'fish'] };

const lookup = new Map<string, string[]>();
for (const [key, words] of Object.entries(SYNONYMS)) {
  lookup.set(key.replace('_', ' '), [key]);
  for (const w of words) lookup.set(w.replace(/\u093c/g, ''), [key]);
}
for (const [w, keys] of Object.entries(GROUPS)) lookup.set(w, keys);

/** Hindi is written with ँ or ं, and with or without the dot below, for the same word. */
export const plainHindi = (s: string) => s.normalize('NFC').replace(/ँ/g, 'ं').replace(/\u093c/g, '');

const clean = (s: string) => plainHindi(s).toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()
  .replace(/^(severe|severely|mild|strong|all|any|the) /, '').replace(/ (allergy|allergic|allergies|intolerant|intolerance|disease|free|products?|items?)$/, '').trim();

/** The labels an allergen word stands for, or undefined when it is not one we know. */
export const resolveAllergen = (word: string) => resolve(clean(word));

function resolve(word: string): string[] | undefined {
  const singular = word.replace(/ies$/, 'y').replace(/(?<=[^s])s$/, '');
  return lookup.get(word) ?? lookup.get(singular) ?? lookup.get(word.replace(/es$/, ''));
}

/** "Peanuts", "groundnut" -> peanut; "nuts" -> peanut + tree_nut. Unknown words are kept, and later fail closed. */
export function normalizeAllergens(input: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of input) {
    const word = clean(raw);
    if (!word || ['none', 'no', 'nil', 'na', 'n a', 'nothing'].includes(word)) continue;
    for (const key of resolve(word) ?? [word.replaceAll(' ', '_')]) out.add(key);
  }
  return [...out].sort();
}

/** Labels from the dataset. Returns null when they are missing or unreadable, which callers treat as unsafe. */
export function parseDishAllergens(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const out = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') return null;
    const keys = resolve(clean(item));
    if (!keys) return null;
    for (const k of keys) out.add(k);
  }
  return [...out].sort();
}

/** Words in a dish name that give an allergen away even when the label is missing. */
const NAME_HINTS: Record<string, RegExp> = {
  peanut: /\b(peanuts?|groundnuts?|moongphali|chikki|satay)\b/i,
  tree_nut: /\b(nuts?|cashews?|kaju|almonds?|badam|pista|pistachios?|walnuts?|hazelnuts?)\b/i,
  dairy: /\b(paneer|butter|cheese|milk|curd|dahi|lassi|kheer|rasmalai|custard|makhani|malai|ghee|cream|raita|yogh?urt|kulfi)\b/i,
  gluten: /\b(naan|roti|paratha|bread|pav|noodles?|wheat|maida|bhature|bhatura|kulcha|brownie|cake|samosa|rava|pasta|pizza|burger)\b/i,
  soy: /\b(soy|soya|tofu)\b/i,
  egg: /\b(eggs?|anda|omelett?e)\b/i,
  shellfish: /\b(prawns?|shrimps?|crabs?|lobsters?|jhinga|squid|shellfish|seafood)\b/i,
  fish: /\b(fish|seafood|pomfret|surmai|tuna|salmon|bangda|anchov(y|ies))\b/i,
};
export const allergensInName = (name: string) => Object.keys(NAME_HINTS).filter((k) => NAME_HINTS[k]!.test(name));

export const label = (key: string) => key.replaceAll('_', ' ');

type DishFacts = { name: string; vegType: string; allergens: string[] | null };

/** Why this dish is unsafe for someone with these allergies, or null when it is safe. Unsure means unsafe. */
export function allergenBlock(dish: DishFacts, avoid: readonly string[]): string | null {
  if (avoid.length === 0) return null;
  const inName = allergensInName(dish.name);
  for (const a of avoid) {
    if (dish.allergens?.includes(a)) return `contains ${label(a)}`;
    if (inName.includes(a)) return `its name indicates ${label(a)}`;
  }
  if (dish.allergens === null) return 'its allergen information is missing, so it cannot be confirmed safe';
  for (const a of avoid) {
    if ((TRACKED as readonly string[]).includes(a)) continue;
    // Veg and egg dishes cannot contain fish. Everything else we have no data for.
    if (a === 'fish' && dish.vegType !== 'nonveg') continue;
    return `restaurants do not declare ${label(a)}, so it cannot be confirmed safe`;
  }
  return null;
}
