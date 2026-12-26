import { Injectable } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.ts';
import { cartItems, carts, confirmations, dishes, restaurants, users } from '../db/schema.ts';
import { normalizeAllergens } from '../domain/allergens.ts';
import { stricterDiet, type Diet } from '../domain/diet.ts';
import { travelMinutes } from '../domain/geo.ts';
import { openState } from '../domain/hours.ts';
import { findDish, restaurantCols, unavailable } from '../catalog/catalog.service.ts';
import { AppError, Ctx } from '../common/context.ts';
import { blockReason, isStale, rulesFor } from '../catalog/safety.ts';
import type { User } from '../users/users.service.ts';
export const MAX_QUANTITY = 50;
export type StatedLimits = { budget?: number; avoid_allergens?: string[]; diet?: Diet };
export async function readCart(tx: Pick<Tx, 'select'>, cart: typeof carts.$inferSelect, user: User) {
  const lines = await tx.select({ d: dishes, quantity: cartItems.quantity }).from(cartItems)
    .innerJoin(dishes, eq(dishes.id, cartItems.dishId)).where(eq(cartItems.userId, user.id)).orderBy(dishes.id);
  const [restaurant] = cart.restaurantId ? await tx.select(restaurantCols).from(restaurants).where(eq(restaurants.id, cart.restaurantId)) : [];
  const rules = rulesFor(user, { avoidAllergens: cart.avoidAllergens, diet: cart.statedDiet });
  const total = lines.reduce((n, l) => n + l.d.price * l.quantity, 0);
  const travel = restaurant ? travelMinutes(restaurant, user) : 0;
  const prep = Math.max(0, ...lines.map((l) => l.d.prepMinutes));
  const budget = cart.statedBudget ?? user.defaultBudget;
  const over = budget !== null && total > budget;
  const problems = lines.flatMap((l) => {
    const why = blockReason(l.d, rules);
    return why ? [`${l.d.name} (${l.d.id}): ${why}`] : [];
  });
  return { lines, restaurant, rules, total, prep, travel, budget, over, problems };
}
export type CartState = Awaited<ReturnType<typeof readCart>>;
export function cartView(cart: typeof carts.$inferSelect, s: CartState, now: Date) {
  const hours = s.restaurant && s.lines.length ? openState(s.restaurant, now) : null;
  return {
    restaurant: s.restaurant ? { restaurant_id: s.restaurant.id, name: s.restaurant.name } : null,
    items: s.lines.map((l) => ({
      dish_id: l.d.id, name: l.d.name, quantity: l.quantity, unit_price: l.d.price, line_total: l.d.price * l.quantity,
      veg_type: l.d.vegType, spice_level: l.d.spiceLevel, allergens: l.d.allergens,
    })),
    total: s.total, currency: 'INR' as const,
    eta_minutes: s.lines.length ? s.prep + s.travel : null,
    budget: s.budget, budget_source: cart.statedBudget !== null ? 'stated' as const : s.budget !== null ? 'profile' as const : null,
    over_budget: s.over, over_budget_by: s.over ? s.total - s.budget! : 0,
    diet: s.rules.diet, avoid_allergens: s.rules.avoid,
    problems: s.problems,
    notes: hours && !hours.open ? [`${s.restaurant!.name} ${hours.reason}. The cart is kept, but it cannot be previewed or ordered while the restaurant is closed.`] : [],
  };
}
export type CartView = ReturnType<typeof cartView>;
const reread = async (tx: Tx, user: User, now: Date) => {
  const [cart] = await tx.select().from(carts).where(eq(carts.userId, user.id));
  return cartView(cart!, await readCart(tx, cart!, user), now);
};
const tooMany = () => new AppError('QUANTITY_TOO_LARGE', `At most ${MAX_QUANTITY} of one dish per order.`, `Use a quantity of ${MAX_QUANTITY} or less.`);

@Injectable()
export class CartService {
  constructor(private readonly ctx: Ctx) {}

  /**
   * Runs `fn` holding this user's cart row lock, so cart edits, previews and orders never interleave.
   * The user is re-read inside the transaction: a profile edited a moment ago already counts.
   */
  async withCart<T>(userId: string, fn: (tx: Tx, cart: typeof carts.$inferSelect, user: User) => Promise<T>): Promise<T> {
    return this.ctx.db.transaction(async (tx) => {
      const now = this.ctx.clock();
      await tx.insert(carts).values({ userId, avoidAllergens: [], updatedAt: now }).onConflictDoNothing();
      const [cart] = await tx.select().from(carts).where(eq(carts.userId, userId)).for('update');
      const [user] = await tx.select().from(users).where(eq(users.id, userId));
      return fn(tx, cart!, user!);
    });
  }

  /** Every cart change goes through here: any open confirmation dies with the old cart. */
  async touch(tx: Tx, userId: string, set: Partial<typeof carts.$inferInsert> = {}) {
    const now = this.ctx.clock();
    await tx.update(carts).set({ ...set, updatedAt: now }).where(eq(carts.userId, userId));
    await tx.update(confirmations).set({ invalidatedAt: now })
      .where(and(eq(confirmations.userId, userId), isNull(confirmations.consumedAt), isNull(confirmations.invalidatedAt)));
  }

  /** Saves limits the user stated for this order. Allergens and diet only ever get stricter. */
  async stateLimits(userId: string, s: StatedLimits) {
    await this.withCart(userId, async (tx, cart) => {
      const [item] = await tx.select({ id: cartItems.dishId }).from(cartItems).where(eq(cartItems.userId, userId)).limit(1);
      const base = isStale(!item, cart.updatedAt, this.ctx.clock()) ? { statedBudget: null, avoidAllergens: [] as string[], statedDiet: null } : cart;
      const next = {
        statedBudget: s.budget ?? base.statedBudget,
        avoidAllergens: [...new Set([...base.avoidAllergens, ...normalizeAllergens(s.avoid_allergens ?? [])])].sort(),
        statedDiet: s.diet ? stricterDiet(s.diet, base.statedDiet) : base.statedDiet,
      };
      if (next.statedBudget !== cart.statedBudget || next.statedDiet !== cart.statedDiet || next.avoidAllergens.join() !== cart.avoidAllergens.join()) {
        await this.touch(tx, userId, next);
      }
    });
  }

  viewCart(userId: string): Promise<CartView> {
    return this.withCart(userId, async (tx, cart, user) => cartView(cart, await readCart(tx, cart, user), this.ctx.clock()));
  }

  async addToCart(userId: string, input: { dish_id: string; quantity: number; replace_cart?: boolean } & StatedLimits): Promise<CartView> {
    await this.stateLimits(userId, input);
    return this.withCart(userId, async (tx, cart, user) => {
      const { d, r } = await findDish(tx, input.dish_id);
      const why = blockReason(d, rulesFor(user, { avoidAllergens: cart.avoidAllergens, diet: cart.statedDiet }));
      if (why) {
        const forOrder = blockReason(d, rulesFor(user)) ? '' : ' The user stated this limit for the current order, not in their profile. It lasts until the order is placed, or until the cart has been empty for 30 minutes.';
        throw new AppError('DISH_BLOCKED', `${d.name} (${d.id}) cannot be added: ${why}.${forOrder}`, 'This rule cannot be overridden. Tell the user why and offer a safe dish from search_restaurants.');
      }
      // Outside opening hours a cart can be prepared; preview and place refuse it. A restaurant that is not taking orders at all is refused here.
      const now = this.ctx.clock(), closed = unavailable(r, user, now);
      if (closed && !(closed.code === 'RESTAURANT_CLOSED' && openState(r, now).opensLater)) throw closed;
      const current = await readCart(tx, cart, user);
      if (current.lines.length && cart.restaurantId !== r.id) {
        if (!input.replace_cart) {
          throw new AppError('DIFFERENT_RESTAURANT', `The cart already has items from ${current.restaurant!.name}, and an order can come from one restaurant only. ${d.name} is from ${r.name}.`,
            'Ask the user whether to replace the cart. If they agree, call add_to_cart again with replace_cart: true.', 409);
        }
        await tx.delete(cartItems).where(eq(cartItems.userId, userId));
      }
      const existing = cart.restaurantId === r.id ? current.lines.find((l) => l.d.id === d.id)?.quantity ?? 0 : 0;
      if (existing + input.quantity > MAX_QUANTITY) throw tooMany();
      await tx.insert(cartItems).values({ userId, dishId: d.id, quantity: input.quantity })
        .onConflictDoUpdate({ target: [cartItems.userId, cartItems.dishId], set: { quantity: sql`${cartItems.quantity} + ${input.quantity}` } });
      await this.touch(tx, userId, { restaurantId: r.id });
      return reread(tx, user, now);
    });
  }

  /** Sets an absolute quantity. 0 removes the dish. */
  async setQuantity(userId: string, dishId: string, quantity: number): Promise<CartView> {
    return this.withCart(userId, async (tx, cart, user) => {
      const { lines } = await readCart(tx, cart, user);
      const line = lines.find((l) => l.d.id === dishId);
      if (!line) {
        throw new AppError('NOT_IN_CART', `${dishId} is not in the cart.`,
          lines.length ? `The cart has: ${lines.map((l) => `${l.d.name} (${l.d.id})`).join(', ')}.` : 'The cart is empty. Use add_to_cart first.', 404);
      }
      if (quantity > MAX_QUANTITY) throw tooMany();
      const where = and(eq(cartItems.userId, userId), eq(cartItems.dishId, dishId));
      if (quantity > 0) {
        // More of a dish that is no longer allowed is still adding it.
        const why = blockReason(line.d, rulesFor(user, { avoidAllergens: cart.avoidAllergens, diet: cart.statedDiet }));
        if (why && quantity > line.quantity) throw new AppError('DISH_BLOCKED', `${line.d.name} cannot be increased: ${why}.`, 'Remove it with remove_from_cart.');
        await tx.update(cartItems).set({ quantity }).where(where);
      } else await tx.delete(cartItems).where(where);
      await this.touch(tx, userId, quantity === 0 && lines.length === 1 ? { restaurantId: null } : {});
      return reread(tx, user, this.ctx.clock());
    });
  }
}
