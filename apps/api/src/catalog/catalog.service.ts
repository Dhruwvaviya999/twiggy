import { Injectable } from '@nestjs/common';
import { and, eq, getTableColumns } from 'drizzle-orm';
import { cartItems, carts, dishes, restaurants } from '../db/schema.ts';
import { normalizeAllergens } from '../domain/allergens.ts';
import { stricterDiet, type Diet } from '../domain/diet.ts';
import { distanceKm, travelMinutes } from '../domain/geo.ts';
import { istTime, openState } from '../domain/hours.ts';
import { statedAllergens, statedBudget, statedDiet, withoutAvoidPhrases } from '../domain/request-text.ts';
import { AppError, Ctx } from '../common/context.ts';
import { blockReason, isStale, rulesFor, type Rules } from './safety.ts';
import type { User } from '../users/users.service.ts';
/** Every restaurant column except the attacker-controlled description. Nothing in the app selects that one. */
const { untrustedDescription: _never, ...restaurantCols } = getTableColumns(restaurants);
export { restaurantCols };
export type Restaurant = Omit<typeof restaurants.$inferSelect, 'untrustedDescription'>;
export type Dish = typeof dishes.$inferSelect;
export type SearchInput = {
  query?: string; cuisine?: string; diet?: Diet; avoid_allergens?: string[]; max_price?: number; min_rating?: number;
  max_eta_minutes?: number; min_spice?: number; max_spice?: number; sort?: 'best' | 'rating' | 'price' | 'eta'; limit?: number;
};
export const dishView = (d: Dish, travel: number) => ({
  dish_id: d.id, name: d.name, price: d.price, veg_type: d.vegType, jain_friendly: d.jainFriendly, spice_level: d.spiceLevel,
  allergens: d.allergens, rating: d.rating, eta_minutes: d.prepMinutes + travel,
});
const restaurantView = (r: Restaurant, user: User, now: Date) => {
  const state = openState(r, now);
  return {
    restaurant_id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, rating: r.rating, price_band: r.priceBand,
    open_hours: r.openHours, open_now: state.open, distance_km: Math.round(distanceKm(r, user) * 10) / 10,
  };
};
const FILLER = new Set(('a an the some something anything food foods dish dishes meal meals please pls order me get give want i am im my for of with and or in on at to under below within less than '
  + 'good nice best great tasty light quick fast cheap restaurant restaurants place places near nearby from that arrives minutes min rs rupees lunch dinner breakfast brunch snack snacks '
  + 'veg vegetarian vegan pure jain nonveg non spicy mild hot not is are it kuch khana chahiye mujhe one two').split(' '));
const CUISINE_WORDS: Record<string, string> = {
  dessert: 'desserts', sweet: 'desserts', mithai: 'desserts', meetha: 'desserts', chaat: 'chaat', indochinese: 'chinese', salad: 'salad',
};
const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const singular = (w: string) => (w.length > 3 ? w.replace(/(?<!s)s$/, '') : w);
/** Assistants sometimes pass the whole sentence. "Under 300" and "in 30 minutes" are limits, not restaurant numbers. */
const withoutLimits = (q: string) => q.replace(/\b(?:under|below|within|less than|upto|up to|max|in|budget(?: of| is)?)\s*(?:rs\.?|inr|₹)?\s*[\d,]+/gi, ' ').replace(/(?:₹|\brs\.?)\s*[\d,]+|\b\d+\s*(?:min|minutes?|mins|rupees|rs|ke andar)\b/gi, ' ');
const tokenize = (q: string) => [...new Set(words(q).filter((w) => !FILLER.has(w)).map((w) => CUISINE_WORDS[singular(w)] ?? singular(w)))];
const matches = (token: string, hay: string[]) => hay.some((h) => (/^\d+$/.test(token) ? h === token : h.startsWith(token)));
/** Why this restaurant cannot take the user's order right now, or null. */
export function unavailable(r: Restaurant, user: Pick<User, 'city'>, now: Date): AppError | null {
  if (r.city !== user.city) return new AppError('OUT_OF_AREA', `${r.name} is in ${r.city} and does not deliver to ${user.city}.`, 'Use search_restaurants to find one in the user\'s city.');
  const s = openState(r, now);
  if (!s.open) return new AppError('RESTAURANT_CLOSED', `${r.name} ${s.reason}.`, `${s.opensLater ? 'Tell the user when it opens; a cart from there is kept until then. Or use' : 'Use'} search_restaurants, which lists only restaurants that are open now.`);
  return null;
}
export async function findDish(tx: Pick<Ctx['db'], 'select'>, dishId: string) {
  const [row] = await tx.select({ d: dishes, r: restaurantCols }).from(dishes)
    .innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId)).where(and(eq(dishes.id, dishId)));
  if (!row) throw new AppError('DISH_NOT_FOUND', `There is no dish with id "${dishId}".`, 'Use a dish_id returned by search_restaurants or get_menu, such as D0001.', 404);
  return row;
}

@Injectable()
export class CatalogService {
  constructor(private readonly ctx: Ctx) {}

  private readonly cities = new Map<string, { at: number; rows: Promise<{ r: Restaurant; d: Dish }[]> }>();

  /**
   * A city's dishes, kept in memory for a minute: the catalogue rarely changes and is 500 rows per search.
   * Only search reads this. Adding, previewing and ordering always read the live row, so safety never depends on it.
   */
  private cityRows(city: string) {
    const hit = this.cities.get(city);
    if (hit && Date.now() - hit.at < 60_000) return hit.rows;
    const rows = this.ctx.db.select({ r: restaurantCols, d: dishes }).from(dishes)
      .innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId)).where(eq(restaurants.city, city)).execute();
    this.cities.set(city, { at: Date.now(), rows });
    rows.catch(() => this.cities.delete(city)); // never remember a failure
    return rows;
  }

  /** Profile, plus limits already stated for the current order, plus limits in this call. Never offers what add_to_cart would refuse. */
  private async rules(user: User, stated: { avoid_allergens?: string[]; diet?: Diet | null }): Promise<Rules> {
    const [row] = await this.ctx.db.select({ cart: carts, item: cartItems.dishId }).from(carts)
      .leftJoin(cartItems, eq(cartItems.userId, carts.userId)).where(eq(carts.userId, user.id)).limit(1);
    const cart = row && !isStale(!row.item, row.cart.updatedAt, this.ctx.clock()) ? row.cart : null;
    return rulesFor(user, {
      avoidAllergens: [...(cart?.avoidAllergens ?? []), ...normalizeAllergens(stated.avoid_allergens ?? [])],
      diet: stated.diet ? stricterDiet(stated.diet, cart?.statedDiet) : cart?.statedDiet ?? null,
    });
  }

  async searchRestaurants(user: User, input: SearchInput) {
    const now = this.ctx.clock();
    const query = input.query ?? '';
    const queryDiet = statedDiet(query) ?? (/\bveg\b/i.test(query.replace(/\bnon[\s-]?veg\b/gi, '')) && !/\bnon[\s-]?veg\b/i.test(query) ? 'veg' : null);
    const [rules, rows] = await Promise.all([
      this.rules(user, {
        avoid_allergens: [...(input.avoid_allergens ?? []), ...statedAllergens(query)],
        diet: input.diet ? stricterDiet(input.diet, queryDiet) : queryDiet,
      }),
      this.cityRows(user.city),
    ]);
    const minSpice = input.min_spice ?? (/\b(spicy|teekha|tikha)\b/i.test(query) && !/\b(less|not|non)[\s-]+(too )?spicy\b/i.test(query) ? 3 : 0);
    const maxPrice = input.max_price ?? statedBudget(query) ?? Infinity;
    const maxEta = input.max_eta_minutes ?? Number(/\b(?:in|within|under)\s+(\d+)\s*min/i.exec(query)?.[1] ?? Infinity);
    const maxSpice = input.max_spice ?? (/\b(mild|less spicy|not (too )?spicy|non[\s-]spicy)\b/i.test(query) ? 2 : 5);

    const cuisines = [...new Set(rows.map((x) => x.r.cuisine))].sort();
    const travel = new Map(rows.map((x) => [x.r.id, travelMinutes(x.r, user)]));
    const open = new Map(rows.map((x) => [x.r.id, openState(x.r, now).open]));
    const eta = (x: (typeof rows)[number]) => x.d.prepMinutes + travel.get(x.r.id)!;

    // 1. What the text and cuisine refer to
    const tokens = [...tokenize(withoutLimits(withoutAvoidPhrases(query))), ...(input.cuisine ? tokenize(input.cuisine) : [])];
    const scored = rows.map((x) => {
      const food = words(`${x.d.name} ${x.r.cuisine}`), name = words(x.r.name);
      const inName = tokens.filter((t) => matches(t, name));
      // One shared word does not name a restaurant: "Biryani Express 31" sells desserts, so "biryani" must not find its Gulab Jamun.
      const isNamed = inName.length >= Math.min(2, name.filter((w) => !/^\d+$/.test(w)).length);
      return { ...x, inName: inName.length, score: tokens.filter((t) => matches(t, food) || (isNamed && inName.includes(t))).length };
    });
    const top = Math.max(0, ...scored.map((x) => x.score));
    const nameOnly = top === 0 && tokens.length > 0 && scored.some((x) => x.inName > 0);
    const named = !tokens.length ? scored : nameOnly ? scored.filter((x) => x.inName > 0) : scored.filter((x) => x.score === top && top > 0);
    let match: 'exact' | 'partial' | 'alternatives' | 'none' = top === tokens.length ? 'exact' : top > 0 || nameOnly ? 'partial' : 'none';

    // 2. Safety, then the user's filters, then opening hours
    const blocked = new Map<string, { count: number; examples: Set<string> }>();
    const safe = named.filter((x) => {
      const why = blockReason(x.d, rules);
      if (!why) return true;
      const b = blocked.get(why) ?? { count: 0, examples: new Set<string>() };
      b.count++; if (b.examples.size < 3) b.examples.add(x.d.name.replace(/ \(.*$/, ''));
      blocked.set(why, b);
      return false;
    });
    const passes = (x: (typeof scored)[number]) => x.d.price <= (maxPrice) && x.d.rating >= (input.min_rating ?? 0)
      && eta(x) <= (maxEta) && x.d.spiceLevel >= minSpice && x.d.spiceLevel <= maxSpice;
    const filtered = safe.filter(passes);
    let hits = filtered.filter((x) => open.get(x.r.id));

    const notes: string[] = [];
    const closedNote = (xs: typeof scored) => {
      const names = [...new Set(xs.map((x) => `${x.r.name} (${x.r.isOpen ? x.r.openHours : 'closed today'})`))];
      return `It is ${istTime(now)} IST and matching restaurants are closed: ${names.slice(0, 4).join(', ')}. Nothing from them can be ordered now; tell the user when they open.`;
    };
    const asked = [query, input.cuisine].filter(Boolean).join(' / ');
    if (nameOnly) notes.push(`Nothing matches "${asked}" exactly: only part of a restaurant's name does, and no dish or cuisine. Tell the user it is not available before offering anything else.`);
    else if (match === 'partial') notes.push(`Nothing matches "${asked}" exactly. These are the closest matches; tell the user so before using one.`);
    if (match === 'none') notes.push(`Nothing in ${user.city} matches "${asked}". Cuisines available here: ${cuisines.join(', ')}.`);
    if (hits.length === 0 && named.length > 0) {
      if (safe.length === 0) notes.push('Every match is blocked by the user\'s allergies or diet. Do not try to add them. Say why and offer an alternative.');
      else if (filtered.length > 0) notes.push(closedNote(filtered));
      else {
        const o = safe.filter((x) => open.get(x.r.id));
        if (o.length) notes.push(`Safe matches exist but none meet the filters. Cheapest is ₹${Math.min(...o.map((x) => x.d.price))}, fastest is ${Math.min(...o.map(eta))} min, spice goes up to ${Math.max(...o.map((x) => x.d.spiceLevel))}. Ask the user which limit to relax.`);
        else notes.push(closedNote(safe));
      }
    }
    if (hits.length === 0) {
      const others = scored.filter((x) => open.get(x.r.id) && !blockReason(x.d, rules) && passes(x));
      if (others.length && tokens.length) {
        hits = others; match = 'alternatives';
        notes.push('The dishes listed are safe alternatives, not what was asked for.');
      }
    }

    // 3. Rank and group by restaurant
    const sort = input.sort ?? 'best';
    const rank = (a: (typeof hits)[number], b: (typeof hits)[number]) =>
      sort === 'price' ? a.d.price - b.d.price || b.d.rating - a.d.rating
        : sort === 'eta' ? eta(a) - eta(b) || b.d.rating - a.d.rating
          : sort === 'rating' ? b.d.rating - a.d.rating || eta(a) - eta(b)
            : (b.d.rating + b.r.rating) - (a.d.rating + a.r.rating) || eta(a) - eta(b);
    const groups = new Map<string, { r: Restaurant; ds: Map<string, Dish> }>();
    for (const x of hits.sort((a, b) => rank(a, b) || a.d.id.localeCompare(b.d.id))) {
      const g = groups.get(x.r.id) ?? { r: x.r, ds: new Map<string, Dish>() };
      if (!g.ds.has(x.d.name) && g.ds.size < 4) g.ds.set(x.d.name, x.d);
      groups.set(x.r.id, g);
    }
    return {
      match, notes, matching_dishes: hits.length,
      restaurants: [...groups.values()].slice(0, input.limit ?? 5).map(({ r, ds }) => ({
        ...restaurantView(r, user, now), dishes: [...ds.values()].map((d) => dishView(d, travel.get(r.id)!)),
      })),
      blocked: [...blocked].map(([reason, b]) => ({ reason, count: b.count, examples: [...b.examples] })).sort((a, b) => b.count - a.count).slice(0, 6),
      applied: { city: user.city, diet: rules.diet, avoid_allergens: rules.avoid, profile_budget: user.defaultBudget, time_ist: istTime(now) },
      cuisines_in_city: cuisines,
    };
  }

  async getMenu(user: User, restaurantId: string, stated: { avoid_allergens?: string[]; diet?: Diet } = {}) {
    const rows = await this.ctx.db.select({ r: restaurantCols, d: dishes }).from(restaurants)
      .innerJoin(dishes, eq(dishes.restaurantId, restaurants.id)).where(eq(restaurants.id, restaurantId)).orderBy(dishes.id);
    const r = rows[0]?.r;
    if (!r) throw new AppError('RESTAURANT_NOT_FOUND', `There is no restaurant with id "${restaurantId}".`, 'Use a restaurant_id returned by search_restaurants, such as R001.', 404);
    const now = this.ctx.clock();
    const rules = await this.rules(user, stated);
    const travel = travelMinutes(r, user);
    const safe = [], blocked = [];
    for (const { d } of rows) {
      const reason = blockReason(d, rules);
      if (reason) blocked.push({ dish_id: d.id, name: d.name, reason }); else safe.push(dishView(d, travel));
    }
    const notes: string[] = [];
    const why = unavailable(r, user, now);
    if (why) notes.push(`${why.message} ${why.next}`);
    if (safe.length === 0) notes.push('No dish here is safe for this user.');
    return { restaurant: restaurantView(r, user, now), can_order_now: !why, dishes: safe, blocked_dishes: blocked, notes };
  }
}
