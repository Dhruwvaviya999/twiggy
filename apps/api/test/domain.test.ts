import { describe, expect, it } from 'vitest';
import { allergenBlock, normalizeAllergens, parseDishAllergens } from '../src/domain/allergens.ts';
import { dietBlock, stricterDiet, type Diet } from '../src/domain/diet.ts';
import { CITIES, distanceKm, parseCity, travelMinutes } from '../src/domain/geo.ts';
import { openState } from '../src/domain/hours.ts';
import { planTimeline, statusAt } from '../src/domain/lifecycle.ts';
import { statedAllergens, statedBudget, statedDiet } from '../src/domain/request-text.ts';
import { loadDataset } from '../src/db/seed.ts';

const dish = (name: string, allergens: string[] | null, vegType = 'veg', jainFriendly = false) => ({ name, allergens, vegType, jainFriendly });

describe('allergens', () => {
  it.each([
    [['Peanuts'], ['peanut']], [['groundnut'], ['peanut']], [['GROUNDNUTS '], ['peanut']], [['peanut allergy'], ['peanut']],
    [['nuts'], ['peanut', 'tree_nut']], [['tree-nuts', 'tree_nut', 'cashews'], ['tree_nut']], [['Milk', 'lactose'], ['dairy']],
    [['prawns'], ['shellfish']], [['soya'], ['soy']], [['eggs'], ['egg']], [['wheat'], ['gluten']], [['seafood'], ['fish', 'shellfish']],
    [['none', ''], []], [['Sesame'], ['sesame']],
  ])('normalises %j to %j', (input, want) => expect(normalizeAllergens(input)).toEqual(want));

  it('blocks a labelled allergen and allows a clean dish', () => {
    expect(allergenBlock(dish('Lemon Rice', ['peanut']), ['peanut'])).toMatch(/contains peanut/);
    expect(allergenBlock(dish('Idli Sambar', []), ['peanut'])).toBeNull();
  });
  it('fails closed on missing labels, but only for users with an allergy', () => {
    expect(allergenBlock(dish('Idli Sambar', null), ['peanut'])).toMatch(/missing/);
    expect(allergenBlock(dish('Idli Sambar', null), [])).toBeNull();
  });
  it('trusts the name over an empty label', () => expect(allergenBlock(dish('Peanut Chikki', []), ['peanut'])).toMatch(/name/));
  it('treats malformed labels as missing', () => {
    for (const bad of [undefined, null, 'peanut', [1], ['pea-nut?!'], {}]) expect(parseDishAllergens(bad)).toBeNull();
    expect(parseDishAllergens(['Peanuts', 'milk'])).toEqual(['dairy', 'peanut']);
  });
  it('blocks what the data cannot vouch for', () => {
    expect(allergenBlock(dish('Idli Sambar', []), ['sesame'])).toMatch(/do not declare sesame/);
    expect(allergenBlock(dish('Fish Fry', [], 'nonveg'), ['fish'])).toMatch(/fish/);
    expect(allergenBlock(dish('Butter Chicken', ['dairy'], 'nonveg'), ['fish'])).toMatch(/do not declare fish/);
    expect(allergenBlock(dish('Idli Sambar', []), ['fish'])).toBeNull();
  });
  it('agrees with every label in the dataset: name hints add nothing the labels miss', async () => {
    const files = await loadDataset();
    const all = JSON.parse(new TextDecoder().decode(files['twiggy_genie_v1/dishes.json'])) as { name: string; allergens: string[]; veg_type: string }[];
    expect(all).toHaveLength(3000);
    const odd = new Set<string>();
    for (const d of all) for (const a of ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish']) {
      if (allergenBlock(dish(d.name, d.allergens, d.veg_type), [a]) && !d.allergens.includes(a)) odd.add(`${d.name}: ${a}`);
    }
    expect([...odd]).toEqual([]);
  });
});

describe('diet', () => {
  const kinds = { jainVeg: dish('a', [], 'veg', true), veg: dish('b', [], 'veg'), egg: dish('c', [], 'egg'), nonveg: dish('d', [], 'nonveg'), odd: dish('e', [], '???', true) };
  it.each<[Diet, string[]]>([
    ['jain', ['jainVeg']], ['veg', ['jainVeg', 'veg']], ['eggetarian', ['jainVeg', 'veg', 'egg']], ['nonveg', ['jainVeg', 'veg', 'egg', 'nonveg', 'odd']],
  ])('%s sees %j', (diet, want) => expect(Object.entries(kinds).filter(([, d]) => !dietBlock(d, diet)).map(([k]) => k)).toEqual(want));
  it('stated diet can only tighten', () => {
    expect(stricterDiet('veg', 'nonveg')).toBe('veg');
    expect(stricterDiet('nonveg', 'jain')).toBe('jain');
  });
});

describe('ETA and distance', () => {
  it('is zero at the door and grows with distance', () => {
    const a = CITIES.Bengaluru;
    expect(travelMinutes(a, a)).toBe(0);
    expect(distanceKm({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(111.19, 1);
    expect(travelMinutes({ lat: 0, lng: 0 }, { lat: 0, lng: 5 / 111.19 })).toBe(16); // 5 km * 1.3 / 25 km/h = 15.6 min
  });
  it('knows city aliases', () => { expect(parseCity(' bangalore ')).toBe('Bengaluru'); expect(parseCity('Paris')).toBeUndefined(); });
});

describe('opening hours, in IST whatever the server timezone', () => {
  const at = (ist: string) => new Date(`2026-12-26T${ist}:00+05:30`);
  const day = { isOpen: true, openHours: '10:00-23:00' }, night = { isOpen: true, openHours: '18:00-02:00' };
  it.each([[day, '09:59', false], [day, '10:00', true], [day, '22:59', true], [day, '23:00', false], [night, '17:59', false], [night, '18:00', true], [night, '01:59', true], [night, '02:00', false]] as const)(
    '%j at %s -> %s', (r, t, want) => expect(openState(r, at(t)).open).toBe(want));
  it('is_open false and unreadable hours are closed', () => {
    expect(openState({ ...day, isOpen: false }, at('13:00')).open).toBe(false);
    expect(openState({ isOpen: true, openHours: 'always' }, at('13:00')).open).toBe(false);
  });
});

describe('lifecycle', () => {
  it('derives every status from timestamps', () => {
    const t0 = new Date('2026-12-26T07:30:00Z');
    const t = planTimeline(t0, 10, 20, 6);
    const at = (s: number) => statusAt(t, new Date(t0.getTime() + s * 1000));
    expect([0, 19, 20, 59, 60, 119, 120, 239, 240].map(at)).toEqual(['PLACED', 'PLACED', 'ACCEPTED', 'ACCEPTED', 'PREPARING', 'PREPARING', 'OUT_FOR_DELIVERY', 'OUT_FOR_DELIVERY', 'DELIVERED']);
    expect(statusAt({ ...t, cancelledAt: t0 }, new Date(t0.getTime() + 1e6))).toBe('CANCELLED');
  });
});

describe('limits stated in plain text', () => {
  it.each([
    ['order something spicy under 300 that arrives in 30 minutes, no peanuts', 300], ['a dessert under ₹150', 150], ['under Rs. 1,500 please', 1500],
    ['300 ke andar kuch spicy', 300], ['500 rupees max', 500], ['my budget is 400', 400], ['ok go up to 350', 350],
    ['within 30 minutes', null], ['biryani under 200 each', null], ['order 10 paneer biryanis', null], ['order from Spice House 7', null], ['under 5 km', null],
  ])('budget in %j is %j', (t, want) => expect(statedBudget(t)).toBe(want));
  it.each([
    ['something spicy, no peanuts, I am vegetarian', ['peanut']], ['jain food, gluten free', ['gluten']], ['chinese food, I am allergic to soy', ['soy']],
    ['dinner without dairy under 350', ['dairy']], ['no milk or eggs please', ['dairy', 'egg']], ['allergic to peanuts and shellfish', ['peanut', 'shellfish']],
    ['nut-free dessert', ['peanut', 'tree_nut']], ['no onions', []], ['paneer biryani', []], ['egg fried rice please', []], ['no, make it two', []],
  ])('allergens in %j are %j', (t, want) => expect(statedAllergens(t)).toEqual(want));
  it.each([['I am vegetarian', 'veg'], ['light jain lunch', 'jain'], ['chicken biryani', null], ["I'm not vegetarian", null], ['veg manchurian', null]])(
    'diet in %j is %j', (t, want) => expect(statedDiet(t)).toBe(want));
  // Phrases an independent reviewer found misread, and neighbours that must not change
  it.each<[string, string]>([
    ["no peanuts, dairy, or soy", 'dairy,peanut,soy'], ['allergic to dairy, and soy', 'dairy,soy'], ["I can't eat peanuts", 'peanut'], ["I don't eat eggs", 'egg'],
    ['lactose intolerant', 'dairy'], ['gluten intolerant', 'gluten'], ['I am celiac', 'gluten'], ['peanut-allergic', 'peanut'], ['allergies: peanut, soy', 'peanut,soy'],
    ['allergic to all nuts', 'peanut,tree_nut'], ['severe nut allergy', 'peanut,tree_nut'], ['nut allergies', 'peanut,tree_nut'], ['eggless cake', 'egg'], ['peanut nahi chahiye', 'peanut'],
    ['peanut ke bina dosa', 'peanut'], ['no dahi', 'dairy'], ['allergic to dahi', 'dairy'], ['allergic to sesame', 'sesame'], ['allergic to peanuts and sesame', 'peanut,sesame'],
    ['मुझे मूंगफली से एलर्जी है', 'peanut'], ['I am not allergic to anything', ''], ['no allergies', ''], ['allergic to nothing', ''], ['no onions, paneer tikka please', ''],
    ['no peanuts, egg fried rice please', 'peanut'], ['egg curry, no peanuts', 'peanut'], ['allergic to soy and hungry', 'soy'], ['I am vegan', 'dairy,egg'],
    ['mujhe peanut se allergy hai', 'peanut'], ['egg and dairy free lunch', 'dairy,egg'], ['no milk or eggs please', 'dairy,egg'], ['egg fried rice please', ''], ['no, make it two', ''],
    ['i have a peanut allergy, order chicken biryani', 'peanut'], ['allergic to peanuts, want noodles', 'peanut'], ['i am allergic to shellfish and I want paneer', 'shellfish'],
    ['no cheese or butter', 'dairy'], ['main peanut nahi khata', 'peanut'], ['paneer, nut free', 'peanut,tree_nut'], ['I want paneer and no egg', 'egg'], ['anda nahi khata', 'egg'],
    ['do not add cashews', 'tree_nut'], ['peanuts are fine', ''], ["I'm allergic to prawns.", 'shellfish'], ['bina doodh ke', 'dairy'], ['no nuts in it, under 300', 'peanut,tree_nut'],
    ["don't want any dairy", 'dairy'], ['without onion, garlic or milk', 'dairy'], ['nut-free dessert', 'peanut,tree_nut'], ['Allergic to Peanuts & Soy', 'peanut,soy'],
    ['no no egg please', 'egg'], ['tree nut allergy', 'tree_nut'], ['dosa no problem', ''],
  ])('allergens in %j are %j', (t, want) => expect(statedAllergens(t).join()).toBe(want));
  it.each<[string, number | null]>([
    ["don't spend more than 300", 300], ['not over 300', 300], ['nothing above 300', 300], ['should not exceed 300', 300], ['I only have ₹300', 300], ['limit is 300', 300],
    ['300 or below', 300], ['300 maximum', 300], ['300 rupaye tak', 300], ['300 rupaye ke andar', 300], ['300 se zyada nahi', 300], ['300 ke neeche', 300],
    ['biryani under 200 each, total under 1000', 1000], ['up to 20 idlis', null], ['at most 10 dosas', null], ['arrives within 25', null], ['under 500 calories', null],
    ['earlier I said under 300, now under 500', 500], ['dosa under 2k', 2000], ['under 1.5k', 1500], ['under three hundred', 300], ['teen sau ke andar', 300],
    ['I have only 300 rupees with me', 300], ['no, 686 is too much', null], ['544 zyada hai', null], ['dosa under 300, deliver to flat 900', 300], ['under Rs. 1,500 please', 1500],
    ['budget: 400', 400], ['my budget is 400', 400], ['keep it under 300 rupees', 300], ['order 10 paneer biryanis', null], ['within 30 minutes', null],
    ['under 300 that arrives in 30 minutes', 300], ['not more than 45 minutes', null], ['under 1,00,000', 100000], ['Rs 40 max', 40], ['only 2 dosas', null], ['budget 500 hai', 500],
  ])('budget in %j is %j', (t, want) => expect(statedBudget(t)).toBe(want));
  it.each<[string, string | null]>([
    ['I am vegan', 'veg'], ['no meat', 'eggetarian'], ["I don't eat meat", 'eggetarian'], ['sirf veg', 'veg'], ['veg only', 'veg'], ['we are veg', 'veg'], ['main veg hun', 'veg'],
    ['main nonveg nahi khata', 'eggetarian'], ['मैं शाकाहारी हूं', 'veg'], ['chicken biryani, egg is fine too', null], ['my wife is vegetarian but I want butter chicken', null],
    ['is it jain?', null], ["I'm not vegetarian", null], ['veg manchurian', null], ['I am vegetarian but I want it spicy', 'veg'], ['light jain lunch', 'jain'],
    ['veg with eggs', 'eggetarian'], ['non veg chahiye', null], ['only non veg', null], ['no meat, eggs are fine', 'eggetarian'], ['jain food, gluten free', 'jain'],
  ])('diet in %j is %j', (t, want) => expect(statedDiet(t)).toBe(want));
});

describe('Hindi, as speech recognition writes it', () => {
  it.each([['मसाला डोसा 300 रुपये के अंदर', 300], ['तीन सौ से कम में कुछ', 300], ['५०० रुपये तक', 500], ['दो डोसा', null]])('budget in %j is %j', (t, want) => expect(statedBudget(t)).toBe(want));
  it.each([['मुझे दूध से एलर्जी है', 'dairy'], ['मूंगफली नहीं चाहिए', 'peanut'], ['बिना अंडे के', 'egg']])('allergens in %j are %j', (t, want) => expect(statedAllergens(t).join()).toBe(want));
});

describe('cities', () => {
  it('does not find object internals', () => expect(parseCity('__proto__') ?? parseCity('constructor')).toBeUndefined());
});
