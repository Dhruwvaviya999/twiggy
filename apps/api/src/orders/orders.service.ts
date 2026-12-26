import { Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { cartItems, confirmations, dishes, orderItems, orders, restaurants } from '../db/schema.ts';
import { planTimeline, statusAt } from '../domain/lifecycle.ts';
import { CartService, cartView, readCart, type CartState, type StatedLimits } from '../cart/cart.service.ts';
import { restaurantCols, unavailable } from '../catalog/catalog.service.ts';
import { AppError, Ctx } from '../common/context.ts';
import { blockReason, rulesFor } from '../catalog/safety.ts';
import type { User } from '../users/users.service.ts';
export const EXTRA_CONFIRMATION_ABOVE = 2000;
const TTL_MS = 10 * 60_000;
const PREVIEW_AGAIN = 'Call preview_order again, show the user the new preview and ask them to confirm it.';
/** What the user is agreeing to: dishes, quantities, prices and the delivery address. */
const hashCart = (s: CartState, user: User) => createHash('sha256').update(JSON.stringify([
  s.restaurant?.id, s.lines.map((l) => [l.d.id, l.quantity, l.d.price]), s.total, user.addressLine, user.city, user.lat, user.lng,
])).digest('hex');
/** The checks shared by preview and place. Both run them in full: time passes between the two. */
function assertOrderable(s: CartState, user: User, now: Date, statedBudget: number | null) {
  if (!s.restaurant || s.lines.length === 0) throw new AppError('CART_EMPTY', 'The cart is empty.', 'Add a dish with add_to_cart first.');
  if (s.problems.length) {
    throw new AppError('CART_UNSAFE', `The cart has dishes this user must not get: ${s.problems.join('; ')}.`, 'Remove them with remove_from_cart, then call preview_order again.');
  }
  const closed = unavailable(s.restaurant, user, now);
  if (closed) throw closed;
  if (statedBudget !== null && s.total > statedBudget) {
    throw new AppError('OVER_STATED_BUDGET', `The total is ₹${s.total}, which is ₹${s.total - statedBudget} over the ₹${statedBudget} limit the user gave for this order.`,
      'Remove or swap items to fit. Only if the user agrees to spend more, call preview_order with the new budget they agreed to.');
  }
}
export type OrderView = Awaited<ReturnType<OrdersService['trackOrder']>>;

@Injectable()
export class OrdersService {
  constructor(private readonly ctx: Ctx, private readonly cart: CartService) {}

  async previewOrder(userId: string, limits: StatedLimits = {}) {
    await this.cart.stateLimits(userId, limits);
    return this.cart.withCart(userId, async (tx, cart, user) => {
      const now = this.ctx.clock();
      const s = await readCart(tx, cart, user);
      assertOrderable(s, user, now, cart.statedBudget);
      const extra = s.total > EXTRA_CONFIRMATION_ABOVE;
      const id = `cnf_${randomBytes(18).toString('base64url')}`;
      const expiresAt = new Date(now.getTime() + TTL_MS);
      await tx.insert(confirmations).values({ id, userId, cartHash: hashCart(s, user), total: s.total, requiresExtra: extra, createdAt: now, expiresAt });
      const warnings: string[] = [];
      if (s.over) warnings.push(`Over budget: ₹${s.total} is ₹${s.total - s.budget!} more than the profile budget of ₹${s.budget}. Tell the user.`);
      if (extra) warnings.push(`The total is above ₹${EXTRA_CONFIRMATION_ABOVE}. Ask the user twice: once for the order, once more for the exact amount. Then pass confirmed_total: ${s.total} to place_order.`);
      return {
        confirmation_id: id, expires_at: expiresAt.toISOString(), requires_extra_confirmation: extra,
        ...cartView(cart, s, now), eta_minutes: s.prep + s.travel, delivery_address: `${user.addressLine}, ${user.city}`, warnings,
      };
    });
  }

  async placeOrder(userId: string, input: { confirmation_id: string; confirmed_total?: number }) {
    const orderId = await this.cart.withCart(userId, async (tx, cart, user) => {
      const now = this.ctx.clock();
      // Single use, decided by one UPDATE. Any error below rolls it back, so a failed attempt does not burn the id.
      const mine = and(eq(confirmations.id, input.confirmation_id), eq(confirmations.userId, userId));
      const [c] = await tx.update(confirmations).set({ consumedAt: now })
        .where(and(mine, isNull(confirmations.consumedAt), isNull(confirmations.invalidatedAt), gt(confirmations.expiresAt, now))).returning();
      if (!c) {
        const [old] = await tx.select().from(confirmations).where(mine);
        if (old?.consumedAt) {
          const [o] = await tx.select({ id: orders.id }).from(orders).where(eq(orders.confirmationId, old.id));
          throw new AppError('CONFIRMATION_USED', `This confirmation was already used for order ${o?.id}. No second order was placed.`, 'Use track_order to follow that order.', 409);
        }
        if (old?.invalidatedAt) throw new AppError('CART_CHANGED', 'The cart or its limits changed after this preview, so the confirmation is no longer valid.', PREVIEW_AGAIN, 409);
        if (old) throw new AppError('CONFIRMATION_EXPIRED', 'This confirmation is older than 10 minutes and has expired.', PREVIEW_AGAIN, 409);
        throw new AppError('CONFIRMATION_NOT_FOUND', 'This confirmation_id is not valid for this user.', 'Call preview_order to get one. Never invent an id.', 404);
      }
      const s = await readCart(tx, cart, user);
      assertOrderable(s, user, now, cart.statedBudget);
      if (hashCart(s, user) !== c.cartHash || s.total !== c.total) throw new AppError('CART_CHANGED', 'The cart, a price or the address changed after this preview.', PREVIEW_AGAIN, 409);
      if (c.requiresExtra && input.confirmed_total === undefined) {
        throw new AppError('EXTRA_CONFIRMATION_REQUIRED', `The total is ₹${c.total}, above ₹${EXTRA_CONFIRMATION_ABOVE}.`,
          `Tell the user the exact total and ask them to confirm it once more. Only then call place_order with confirmed_total: ${c.total}.`);
      }
      if (input.confirmed_total !== undefined && input.confirmed_total !== c.total) {
        throw new AppError('TOTAL_MISMATCH', `confirmed_total is ₹${input.confirmed_total} but the previewed total is ₹${c.total}.`, 'Confirm the previewed total with the user and pass exactly that number.');
      }

      const id = `ord_${randomBytes(9).toString('base64url')}`;
      await tx.insert(orders).values({
        id, userId, restaurantId: s.restaurant!.id, confirmationId: c.id, total: s.total, etaMinutes: s.prep + s.travel,
        deliveryAddress: `${user.addressLine}, ${user.city}`, ...planTimeline(now, s.prep, s.travel, this.ctx.simSecondsPerMinute),
      });
      await tx.insert(orderItems).values(s.lines.map((l) => ({ orderId: id, dishId: l.d.id, name: l.d.name, unitPrice: l.d.price, quantity: l.quantity })));
      await tx.delete(cartItems).where(eq(cartItems.userId, userId));
      await this.cart.touch(tx, userId, { restaurantId: null, statedBudget: null, avoidAllergens: [], statedDiet: null });
      return id;
    });
    return this.trackOrder(userId, orderId);
  }

  async loadOrders(userId: string, orderId?: string, limit = 1) {
    const rows = await this.ctx.db.select({ o: orders, r: restaurantCols }).from(orders).innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
      .where(and(eq(orders.userId, userId), orderId ? eq(orders.id, orderId) : undefined)).orderBy(desc(orders.placedAt)).limit(limit);
    const now = this.ctx.clock();
    return Promise.all(rows.map(async ({ o, r }) => {
      const items = await this.ctx.db.select().from(orderItems).where(eq(orderItems.orderId, o.id));
      const status = statusAt(o, now);
      return {
        order_id: o.id, status, restaurant: { restaurant_id: r.id, name: r.name },
        items: items.map((i) => ({ dish_id: i.dishId, name: i.name, quantity: i.quantity, unit_price: i.unitPrice })),
        total: o.total, currency: 'INR' as const, delivery_address: o.deliveryAddress, eta_minutes: o.etaMinutes,
        placed_at: o.placedAt.toISOString(), can_cancel: status === 'PLACED' || status === 'ACCEPTED',
        timeline: [
          ['PLACED', o.placedAt], ['ACCEPTED', o.acceptedAt], ['PREPARING', o.preparingAt], ['OUT_FOR_DELIVERY', o.outForDeliveryAt], ['DELIVERED', o.deliveredAt],
        ].filter(([, at]) => !o.cancelledAt || (at as Date) <= o.cancelledAt)
          .map(([s, at]) => ({ status: s as string, at: (at as Date).toISOString(), reached: (at as Date) <= now })),
      };
    }));
  }

  async trackOrder(userId: string, orderId?: string) {
    const [order] = await this.loadOrders(userId, orderId);
    if (!order) {
      throw orderId ? new AppError('ORDER_NOT_FOUND', `This user has no order "${orderId}".`, 'Call track_order without an order_id to get their latest order.', 404)
        : new AppError('ORDER_NOT_FOUND', 'This user has no orders yet.', 'Start with search_restaurants.', 404);
    }
    return order;
  }

  listOrders(userId: string, limit = 10): Promise<OrderView[]> {
    return this.loadOrders(userId, undefined, limit);
  }

  async cancelOrder(userId: string, orderId: string) {
    const now = this.ctx.clock();
    // The time check sits in the UPDATE itself, so a cancel cannot slip in after cooking starts.
    const done = await this.ctx.db.update(orders).set({ cancelledAt: now })
      .where(and(eq(orders.id, orderId), eq(orders.userId, userId), isNull(orders.cancelledAt), gt(orders.preparingAt, now))).returning({ id: orders.id });
    const order = await this.trackOrder(userId, orderId);
    if (done.length === 0) {
      throw order.status === 'CANCELLED' ? new AppError('ALREADY_CANCELLED', 'This order was already cancelled.', 'Nothing more to do.', 409)
        : new AppError('TOO_LATE_TO_CANCEL', `The order is ${order.status}. Orders can be cancelled only before PREPARING.`, 'Tell the user it can no longer be cancelled.', 409);
    }
    return order;
  }

  /** Order memory: what this user orders most, with anything their profile now rules out marked. */
  async usualOrders(user: User) {
    const rows = await this.ctx.db.select({ o: orders, i: orderItems, d: dishes, r: restaurantCols }).from(orders)
      .innerJoin(orderItems, eq(orderItems.orderId, orders.id)).innerJoin(dishes, eq(dishes.id, orderItems.dishId))
      .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
      .where(and(eq(orders.userId, user.id), isNull(orders.cancelledAt))).orderBy(desc(orders.placedAt)).limit(200);
    const by = new Map<string, { dish_id: string; name: string; price: number; restaurant_id: string; restaurant: string; times_ordered: number; usual_quantity: number; blocked_reason: string | null; restaurant_open_now: boolean }>();
    const now = this.ctx.clock();
    for (const { i, d, r } of rows) {
      const u = by.get(d.id) ?? {
        dish_id: d.id, name: d.name, price: d.price, restaurant_id: r.id, restaurant: r.name, times_ordered: 0, usual_quantity: i.quantity,
        blocked_reason: blockReason(d, rulesFor(user)), restaurant_open_now: !unavailable(r, user, now),
      };
      u.times_ordered++;
      by.set(d.id, u);
    }
    return { usual: [...by.values()].sort((a, b) => b.times_ordered - a.times_ordered).slice(0, 5) };
  }
}
