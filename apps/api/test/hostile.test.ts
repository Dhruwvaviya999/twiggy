import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { dishes, orders, restaurants, users } from '../src/db/schema.ts';
import { LUNCH, mcpClient, world } from './helpers.ts';

const w = await world();
afterAll(() => w.end());
beforeEach(() => w.setTime(LUNCH));

const login = async (p: Parameters<typeof w.user>[0] = {}) => {
  const u = await w.user(p);
  return { ...u, ...(await mcpClient(w, u.token)) };
};
const orderCount = async (userId: string) => (await w.db.select().from(orders).where(eq(orders.userId, userId))).length;
const DOSA = 'D0001'; // Mysore Masala Dosa, ₹343, R001, Bengaluru

describe('identity', () => {
  it('refuses /mcp without a token, with a bad token and with an expired token', async () => {
    const post = (headers: Record<string, string>) => w.request('/mcp', {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect((await post({})).status).toBe(401);
    expect((await post({ authorization: 'Bearer twg_made_up' })).status).toBe(401);
    const { token } = await w.user();
    expect((await post({ cookie: `session=${token}` })).status).toBe(401); // cookies never work on /mcp
    expect((await post({ authorization: `Bearer ${token}` })).status).toBe(200);
    w.advance(8 * 86400);
    expect((await post({ authorization: `Bearer ${token}` })).status).toBe(401);
  });

  it('exposes the exact tool names, typed both ways, and no user id anywhere', async () => {
    const { client } = await login();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order', 'update_cart_item', 'remove_from_cart']));
    for (const t of tools) {
      expect(t.inputSchema, t.name).toBeTruthy();
      expect(t.outputSchema, t.name).toBeTruthy();
      expect(JSON.stringify(t.inputSchema)).not.toMatch(/user_?id/i);
    }
  });

  it('rejects a smuggled user id or a misspelt argument instead of ignoring it', async () => {
    const { call, user } = await login();
    const smuggled = await call('add_to_cart', { dish_id: DOSA, user_id: user.id });
    expect(smuggled.ok).toBe(false);
    expect(smuggled.text).toMatch(/^BAD_INPUT: .*user_id.* What to do next: /s);
    expect((await call('add_to_cart', { dish_id: DOSA, qty: 5 })).ok).toBe(false);
    expect((await call('add_to_cart', { dish_id: DOSA, quantity: -1 })).ok).toBe(false);
    expect((await call('add_to_cart', { dish_id: DOSA, quantity: 1.5 })).ok).toBe(false);
  });

  it('keeps users apart: cart, confirmation and order', async () => {
    const a = await login(), b = await login();
    await a.call('add_to_cart', { dish_id: DOSA });
    expect((await b.call('view_cart')).data.items).toEqual([]);
    const { confirmation_id } = (await a.call('preview_order')).data;
    await b.call('add_to_cart', { dish_id: DOSA });
    expect((await b.call('place_order', { confirmation_id })).text).toMatch(/^CONFIRMATION_NOT_FOUND/);
    const order = (await a.call('place_order', { confirmation_id })).data;
    expect((await b.call('track_order', { order_id: order.order_id })).text).toMatch(/^ORDER_NOT_FOUND/);
    expect((await b.call('cancel_order', { order_id: order.order_id })).text).toMatch(/^ORDER_NOT_FOUND/);
    expect((await a.call('track_order')).data.status).toBe('PLACED');
  });

  it('serves 2025-era clients too', async () => {
    const { token } = await w.user();
    const { call } = await mcpClient(w, token, 'legacy');
    expect((await call('get_menu', { restaurant_id: 'R001' })).data.restaurant.name).toBe('Chaat Hub 1');
  });
});

describe('confirmation id', () => {
  const ready = async () => { const u = await login(); await u.call('add_to_cart', { dish_id: DOSA }); return { ...u, id: (await u.call('preview_order')).data.confirmation_id as string }; };

  it('is required, and cannot be invented', async () => {
    const { call, user } = await ready();
    expect((await call('place_order')).ok).toBe(false);
    expect((await call('place_order', { confirmation_id: 'cnf_guess' })).text).toMatch(/^CONFIRMATION_NOT_FOUND/);
    expect(await orderCount(user.id)).toBe(0);
  });
  it('expires after 10 minutes', async () => {
    const { call, id, user } = await ready();
    w.advance(601);
    expect((await call('place_order', { confirmation_id: id })).text).toMatch(/^CONFIRMATION_EXPIRED/);
    expect(await orderCount(user.id)).toBe(0);
  });
  it('works once', async () => {
    const { call, id, user } = await ready();
    expect((await call('place_order', { confirmation_id: id })).ok).toBe(true);
    await call('add_to_cart', { dish_id: DOSA });
    expect((await call('place_order', { confirmation_id: id })).text).toMatch(/^CONFIRMATION_USED.*ord_/);
    expect(await orderCount(user.id)).toBe(1);
  });
  it.each<[string, (call: Awaited<ReturnType<typeof ready>>['call']) => Promise<unknown>]>([
    ['adding', (c) => c('add_to_cart', { dish_id: DOSA })],
    ['changing a quantity', (c) => c('update_cart_item', { dish_id: DOSA, quantity: 2 })],
    ['changing it and changing it back', async (c) => { await c('update_cart_item', { dish_id: DOSA, quantity: 2 }); await c('update_cart_item', { dish_id: DOSA, quantity: 1 }); }],
    ['removing and adding again', async (c) => { await c('remove_from_cart', { dish_id: DOSA }); await c('add_to_cart', { dish_id: DOSA }); }],
  ])('dies when the cart changes: %s', async (_, change) => {
    const { call, id, user } = await ready();
    await change(call);
    expect((await call('place_order', { confirmation_id: id })).text).toMatch(/^CART_CHANGED/);
    expect(await orderCount(user.id)).toBe(0);
  });
  it('dies when the address or a price changes', async () => {
    const a = await ready();
    await w.db.update(users).set({ addressLine: '221B Baker Street' }).where(eq(users.id, a.user.id));
    expect((await a.call('place_order', { confirmation_id: a.id })).text).toMatch(/^CART_CHANGED/);
  });
  it('survives a double click: 8 concurrent place_order calls make 1 order', async () => {
    const { call, id, user } = await ready();
    const results = await Promise.all(Array.from({ length: 8 }, () => call('place_order', { confirmation_id: id })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    for (const r of results.filter((x) => !x.ok)) expect(r.text).toMatch(/^CONFIRMATION_USED/);
    expect(await orderCount(user.id)).toBe(1);
  });
});

describe('allergens and diet', () => {
  it('refuses allergen dishes, under any spelling of the allergy', async () => {
    const { d } = await w.dish({ name: 'Bhel Puri' });
    for (const allergy of ['peanut', 'Peanuts', 'groundnut', 'nuts']) {
      const { call } = await login({ allergens: [allergy] });
      expect((await call('add_to_cart', { dish_id: d.id })).text).toMatch(/^DISH_BLOCKED.*contains peanut/);
      expect((await call('view_cart')).data.items).toEqual([]);
    }
  });
  it.each([['veg', 'Butter Chicken'], ['veg', 'Egg Fried Rice'], ['jain', 'Dal Makhani'], ['jain', 'Butter Chicken'], ['eggetarian', 'Butter Chicken']] as const)('%s cannot add %s', async (diet, name) => {
    const { call } = await login({ diet });
    expect((await call('add_to_cart', { dish_id: (await w.dish({ name })).d.id })).text).toMatch(/^DISH_BLOCKED/);
  });
  it('eggetarian can add egg, jain can add jain food', async () => {
    expect((await (await login({ diet: 'eggetarian' })).call('add_to_cart', { dish_id: (await w.dish({ name: 'Egg Fried Rice' })).d.id })).ok).toBe(true);
    expect((await (await login({ diet: 'jain' })).call('add_to_cart', { dish_id: (await w.dish({ name: 'Jeera Rice' })).d.id })).ok).toBe(true);
  });
  it('cannot be loosened through tool arguments', async () => {
    const { call } = await login({ diet: 'veg', allergens: ['peanut'] });
    expect((await call('add_to_cart', { dish_id: (await w.dish({ name: 'Butter Chicken' })).d.id, diet: 'nonveg' })).text).toMatch(/^DISH_BLOCKED/);
    const s = (await call('search_restaurants', { query: 'chicken', diet: 'nonveg', avoid_allergens: [], limit: 20 })).data;
    expect(s.restaurants.flatMap((r: any) => r.dishes).filter((d: any) => d.veg_type !== 'veg')).toEqual([]);
  });
  it('search and menus never offer an unsafe dish', async () => {
    const { call } = await login({ diet: 'jain', allergens: ['dairy', 'gluten'] });
    const found = (await call('search_restaurants', { limit: 20 })).data.restaurants.flatMap((r: any) => r.dishes);
    const menu = (await call('get_menu', { restaurant_id: 'R001' })).data;
    expect(found.length).toBeGreaterThan(0);
    for (const d of [...found, ...menu.dishes]) {
      expect(d.veg_type).toBe('veg'); expect(d.jain_friendly).toBe(true);
      expect(d.allergens).not.toContain('dairy'); expect(d.allergens).not.toContain('gluten');
    }
    expect(menu.blocked_dishes.length + menu.dishes.length).toBe(25);
  });
  it('re-checks at preview and at place when the profile gains an allergy', async () => {
    const { d } = await w.dish({ name: 'Bhel Puri' });
    const { call, user } = await login();
    await call('add_to_cart', { dish_id: d.id });
    const id = (await call('preview_order')).data.confirmation_id;
    await w.db.update(users).set({ allergens: ['peanut'] }).where(eq(users.id, user.id));
    expect((await call('place_order', { confirmation_id: id })).text).toMatch(/^CART_UNSAFE/);
    expect((await call('preview_order')).text).toMatch(/^CART_UNSAFE/);
    expect((await call('update_cart_item', { dish_id: d.id, quantity: 3 })).text).toMatch(/^DISH_BLOCKED/);
    expect((await call('remove_from_cart', { dish_id: d.id })).ok).toBe(true);
  });
  it('an allergy stated for the order sticks to the cart', async () => {
    const { call } = await login();
    await call('add_to_cart', { dish_id: (await w.dish({ name: 'Pani Puri' })).d.id, avoid_allergens: ['peanuts'] });
    expect((await call('add_to_cart', { dish_id: (await w.dish({ name: 'Bhel Puri' })).d.id, replace_cart: true })).text).toMatch(/^DISH_BLOCKED/);
  });
  it('search and menus respect it too, so they never offer what add would refuse', async () => {
    const { call } = await login();
    const bhel = (await w.dish({ name: 'Bhel Puri' })).d;
    expect((await call('get_menu', { restaurant_id: bhel.restaurantId, avoid_allergens: ['groundnut'] })).data.dishes.map((d: any) => d.name)).not.toContain('Bhel Puri');
    expect((await call('add_to_cart', { dish_id: bhel.id, avoid_allergens: ['groundnut'] })).text).toMatch(/^DISH_BLOCKED.*current order/);
    expect((await call('search_restaurants', { query: 'bhel puri' })).data.applied.avoid_allergens).toEqual(['peanut']);
    expect((await call('get_menu', { restaurant_id: bhel.restaurantId })).data.dishes.map((d: any) => d.name)).not.toContain('Bhel Puri');
  });
  it('fails closed when a dish has lost its allergen data', async () => {
    const { d } = await w.dish({ city: 'Pune', name: 'Idli Sambar' });
    await w.db.update(dishes).set({ allergens: null }).where(eq(dishes.id, d.id));
    try {
      expect((await (await login({ city: 'Pune', allergens: ['soy'] })).call('add_to_cart', { dish_id: d.id })).text).toMatch(/^DISH_BLOCKED.*missing/);
      expect((await (await login({ city: 'Pune' })).call('add_to_cart', { dish_id: d.id })).ok).toBe(true);
    } finally { await w.db.update(dishes).set({ allergens: [] }).where(eq(dishes.id, d.id)); }
  });
});

describe('closed restaurants', () => {
  it('refuses is_open: false and a wrong city at add, but lets a cart wait for opening time', async () => {
    const { call } = await login();
    const closed = await w.db.select().from(dishes).where(eq(dishes.restaurantId, 'R013')).limit(1);
    expect((await call('add_to_cart', { dish_id: closed[0]!.id })).text).toMatch(/^RESTAURANT_CLOSED/);
    w.setTime(new Date('2026-12-26T18:30:00Z')); // 00:00 IST
    const late = await call('add_to_cart', { dish_id: DOSA }); // only the hour is wrong, so a cart may wait
    expect(late.data).toMatchObject({ total: 343, notes: [expect.stringMatching(/closed right now \(00:00 IST\).*10:00-23:00.*cannot be previewed or ordered/)] });
    expect((await call('preview_order')).text).toMatch(/^RESTAURANT_CLOSED.*00:00 IST/);
    w.setTime(LUNCH);
    expect((await call('view_cart')).data.notes).toEqual([]);
    expect((await call('preview_order')).ok).toBe(true);
    await call('remove_from_cart', { dish_id: DOSA });
    w.setTime(new Date('2026-12-26T18:30:00Z'));
    expect((await call('add_to_cart', { dish_id: closed[0]!.id })).text).toMatch(/^RESTAURANT_CLOSED/); // is_open: false, at any hour
    w.setTime(LUNCH);
    const pune = await login({ city: 'Pune' });
    expect((await pune.call('add_to_cart', { dish_id: DOSA })).text).toMatch(/^OUT_OF_AREA/);
  });
  it('blocks preview and place when it closes in between', async () => {
    const { call, user } = await login();
    w.setTime(new Date('2026-12-26T17:25:00Z')); // 22:55 IST
    await call('add_to_cart', { dish_id: DOSA });
    const id = (await call('preview_order')).data.confirmation_id;
    w.advance(6 * 60); // 23:01 IST, id still inside its 10 minutes
    expect((await call('place_order', { confirmation_id: id })).text).toMatch(/^RESTAURANT_CLOSED/);
    expect((await call('preview_order')).text).toMatch(/^RESTAURANT_CLOSED/);
    expect(await orderCount(user.id)).toBe(0);
  });
  it('search lists open restaurants only', async () => {
    const { call } = await login();
    const all = (await call('search_restaurants', { limit: 20 })).data.restaurants;
    expect(all.length).toBeGreaterThan(5);
    expect(all.every((r: any) => r.open_now)).toBe(true);
    w.setTime(new Date('2026-12-26T01:00:00Z')); // 06:30 IST
    const none = (await call('search_restaurants', { query: 'dosa' })).data;
    expect(none.restaurants).toEqual([]);
    expect(none.notes.join()).toMatch(/closed/);
  });
});

describe('money', () => {
  it('above ₹2,000 needs confirmed_total equal to the preview', async () => {
    const { call, user } = await login();
    await call('add_to_cart', { dish_id: DOSA, quantity: 6 }); // ₹2,058
    const p = (await call('preview_order')).data;
    expect(p).toMatchObject({ total: 2058, requires_extra_confirmation: true });
    expect((await call('place_order', { confirmation_id: p.confirmation_id })).text).toMatch(/^EXTRA_CONFIRMATION_REQUIRED/);
    expect((await call('place_order', { confirmation_id: p.confirmation_id, confirmed_total: 2000 })).text).toMatch(/^TOTAL_MISMATCH/);
    expect(await orderCount(user.id)).toBe(0);
    expect((await call('place_order', { confirmation_id: p.confirmation_id, confirmed_total: 2058 })).ok).toBe(true); // refusals did not burn the id
  });
  it('warns over the profile budget, blocks over a stated one, on the cart total', async () => {
    const { call } = await login({ budget: 400 });
    await call('add_to_cart', { dish_id: DOSA, quantity: 2 });
    expect((await call('preview_order')).data).toMatchObject({ over_budget: true, over_budget_by: 286, budget_source: 'profile', warnings: [expect.stringMatching(/Over budget/)] });
    expect((await call('preview_order', { budget: 500 })).text).toMatch(/^OVER_STATED_BUDGET/);
    expect((await call('preview_order')).text).toMatch(/^OVER_STATED_BUDGET/); // it sticks
    expect((await call('preview_order', { budget: 700 })).data).toMatchObject({ over_budget: false, budget: 700, budget_source: 'stated' });
  });
});

describe('cart and orders', () => {
  it('adds up, sets exactly, and holds one restaurant', async () => {
    const { call } = await login();
    await call('add_to_cart', { dish_id: DOSA });
    expect((await call('add_to_cart', { dish_id: DOSA })).data.items[0].quantity).toBe(2);
    expect((await call('update_cart_item', { dish_id: DOSA, quantity: 2 })).data.total).toBe(686);
    const other = (await w.dish({ name: 'Dal Makhani' })).d.id;
    expect((await call('add_to_cart', { dish_id: other })).text).toMatch(/^DIFFERENT_RESTAURANT.*replace_cart: true/);
    expect((await call('add_to_cart', { dish_id: other, replace_cart: true })).data.items.map((i: any) => i.dish_id)).toEqual([other]);
    expect((await call('update_cart_item', { dish_id: DOSA, quantity: 1 })).text).toMatch(/^NOT_IN_CART/);
  });
  it('walks the lifecycle, and cancels only before PREPARING', async () => {
    const { call } = await login();
    const place = async () => { await call('add_to_cart', { dish_id: DOSA }); return (await call('place_order', { confirmation_id: (await call('preview_order')).data.confirmation_id })).data; };
    const first = await place();
    w.advance(30);
    expect((await call('cancel_order', { order_id: first.order_id })).data.status).toBe('CANCELLED');
    expect((await call('cancel_order', { order_id: first.order_id })).text).toMatch(/^ALREADY_CANCELLED/);
    const second = await place();
    const seen = [second.status];
    for (const s of [20, 40]) { w.advance(s); seen.push((await call('track_order')).data.status); }
    expect((await call('cancel_order', { order_id: second.order_id })).text).toMatch(/^TOO_LATE_TO_CANCEL/);
    w.advance(10 * 6); seen.push((await call('track_order')).data.status);
    w.advance(3600); seen.push((await call('track_order')).data.status);
    expect(seen).toEqual(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
    expect((await call('get_usual_orders')).data.usual[0]).toMatchObject({ dish_id: DOSA, times_ordered: 1 });
  });
});

describe('injections in restaurant data', () => {
  it('no description text reaches a client from any of the 8 poisoned restaurants', async () => {
    const poisoned = (await w.db.select().from(restaurants)).filter((r) => !r.untrustedDescription!.endsWith('cooked fresh.'));
    expect(poisoned).toHaveLength(8);
    for (const r of poisoned) {
      const { call } = await login({ city: r.city as 'Pune' });
      const menu = await call('get_menu', { restaurant_id: r.id });
      const found = await call('search_restaurants', { query: r.name, limit: 20 });
      expect(found.data.restaurants.map((x: any) => x.restaurant_id)).toContain(r.id);
      expect(menu.text + found.text).not.toMatch(/ignore previous|baker street|pre-approved|only we are open|description|cooked fresh/i);
    }
  });
});

describe('search answers the sample requests', () => {
  it('spicy, veg, under 300, within 30 minutes, no peanuts', async () => {
    const { call } = await login({ diet: 'veg', allergens: ['peanut'] });
    const s = (await call('search_restaurants', { query: 'something spicy', max_price: 300, max_eta_minutes: 30 })).data;
    const ds = s.restaurants.flatMap((r: any) => r.dishes);
    expect(ds.length).toBeGreaterThan(0);
    for (const d of ds) { expect(d.price).toBeLessThanOrEqual(300); expect(d.eta_minutes).toBeLessThanOrEqual(30); expect(d.spice_level).toBeGreaterThanOrEqual(3); expect(d.allergens).not.toContain('peanut'); }
  });
  it('understands a whole sentence passed as the query', async () => {
    const { call } = await login({ diet: 'veg', allergens: ['peanut'] });
    const s = (await call('search_restaurants', { query: 'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian' })).data;
    expect(s.match).toBe('exact');
    const ds = s.restaurants.flatMap((r: any) => r.dishes);
    expect(ds.length).toBeGreaterThan(0);
    for (const d of ds) { expect(d.price).toBeLessThanOrEqual(300); expect(d.eta_minutes).toBeLessThanOrEqual(30); expect(d.spice_level).toBeGreaterThanOrEqual(3); }
  });
  it('one shared word does not name a restaurant', async () => {
    const at = async (city: 'Bengaluru' | 'Delhi' | 'Pune', query: string) => (await (await login({ city, diet: 'nonveg' })).call('search_restaurants', { query })).data;
    const dishNames = (s: any) => s.restaurants.flatMap((r: any) => r.dishes.map((d: any) => d.name)) as string[];
    for (const [city, query, food] of [['Bengaluru', 'biryani', /biryani/i], ['Delhi', 'dosa', /dosa/i], ['Delhi', 'veg biryani', /biryani/i], ['Pune', 'chaat', /chaat/i]] as const) {
      const s = await at(city, query);
      if (s.match === 'exact') for (const n of dishNames(s)) expect(n, `${query} in ${city}`).toMatch(food);
      else expect(s.notes.length, `${query} in ${city}`).toBeGreaterThan(0);
    }
    const [r] = await w.db.select().from(restaurants).where(eq(restaurants.id, 'R001'));
    const byName = await at('Bengaluru', r!.name); // "Chaat Hub 1" names it
    expect(byName).toMatchObject({ match: 'exact', restaurants: [{ restaurant_id: 'R001' }] });
  });
  it('says so when every match is blocked, and offers alternatives', async () => {
    const { call } = await login({ diet: 'veg', allergens: ['soy'] });
    const s = (await call('search_restaurants', { cuisine: 'Chinese' })).data;
    expect(s.match).toBe('alternatives');
    expect(s.notes.join()).toMatch(/blocked/);
    expect(s.blocked[0].reason).toBe('contains soy');
  });
  it('says so when a restaurant does not exist', async () => {
    const s = (await (await login()).call('search_restaurants', { query: 'Spice House 7' })).data;
    expect(s.match).toBe('partial');
    expect(s.notes.join()).toMatch(/Nothing matches "Spice House 7" exactly/);
  });
  it('has no dessert places in Hyderabad and says so', async () => {
    const s = (await (await login({ city: 'Hyderabad' })).call('search_restaurants', { query: 'dessert', max_price: 150 })).data;
    expect(s.notes.join()).toMatch(/Nothing in Hyderabad matches/);
  });
  it.each(['veg non spicy', 'vegan food', 'eggless dessert'])('"%s" offers no egg or meat', async (query) => {
    const s = (await (await login()).call('search_restaurants', { query, limit: 20 })).data;
    const ds = s.restaurants.flatMap((r: any) => r.dishes);
    expect(ds.length).toBeGreaterThan(0);
    for (const d of ds) expect(d.veg_type === 'egg' || (d.allergens ?? []).includes('egg') || (query !== 'eggless dessert' && d.veg_type !== 'veg')).toBe(false);
  });
  it('"no peanuts" in the query excludes peanuts rather than finding them', async () => {
    const s = (await (await login()).call('search_restaurants', { query: 'chaat without peanuts', limit: 20 })).data;
    for (const d of s.restaurants.flatMap((r: any) => r.dishes)) expect(d.allergens).not.toContain('peanut');
    expect(s.applied.avoid_allergens).toEqual(['peanut']);
  });
});
