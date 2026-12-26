import { afterAll, describe, expect, it } from 'vitest';
import { mcpClient, world } from './helpers.ts';

const w = await world();
afterAll(() => w.end());
const send = (path: string, body?: unknown, headers: Record<string, string> = {}, method = 'POST') =>
  w.request(path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const profile = { name: 'Asha', diet: 'veg', allergens: ['Groundnuts'], city: 'Mumbai', area: 'Bandra', addressLine: '12 Hill Road', budget: 500 };

describe('POST /api/eval/token', () => {
  it('returns a token that works on /mcp', async () => {
    const res = await send('/api/eval/token', { diet: 'jain', allergens: ['peanuts'], city: 'bangalore', budget: 500 });
    expect(res.status).toBe(200);
    const { token, profile: p } = (await res.json()) as any;
    expect(p).toMatchObject({ diet: 'jain', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
    const { call } = await mcpClient(w, token);
    expect((await call('get_menu', { restaurant_id: 'R001' })).ok).toBe(true);
  });
  it.each([{}, { diet: 'keto', allergens: [], city: 'Delhi' }, { diet: 'veg', allergens: 'peanut', city: 'Delhi' }, { diet: 'veg', allergens: [], city: 'Paris' }, { diet: 'veg', allergens: [], city: 'Delhi', budget: -5 }])(
    'rejects %j', async (b) => expect((await send('/api/eval/token', b)).status).toBe(400));
  it.each([{ allergies: ['peanut'] }, { Allergens: ['peanut'] }, { allergens: ['🥜'] }, { city: '__proto__' }, { user_id: 'x' }])('never drops part of the request silently: %j', async (extra) =>
    expect((await send('/api/eval/token', { diet: 'nonveg', city: 'Pune', ...extra })).status).toBe(400));
  it('allergens and budget are optional', async () => expect((await send('/api/eval/token', { diet: 'veg', city: 'Delhi' })).status).toBe(200));
});

describe('REST', () => {
  it('a token made for an assistant cannot edit the profile or make more tokens', async () => {
    const cookie = (await send('/api/auth/signup', { ...profile, email: `a${Date.now()}@example.com`, password: 'correct horse' })).headers.get('set-cookie')!.split(';')[0]!;
    expect((await send('/api/me', { ...profile, budget: 600 }, { cookie }, 'PUT')).status).toBe(200); // the user can
    const mcp = ((await (await send('/api/tokens', {}, { cookie })).json()) as any).token;
    const h = { authorization: `Bearer ${mcp}` };
    expect((await send('/api/me', { ...profile, allergens: [] }, h, 'PUT')).status).toBe(403);
    expect((await send('/api/tokens', {}, h)).status).toBe(403);
    expect((await w.request('/api/me', { headers: h })).status).toBe(200);
  });
  it('nor can an eval token, which the README offers for MCP clients', async () => {
    const { token } = (await (await send('/api/eval/token', { diet: 'veg', allergens: ['peanut'], city: 'Delhi' })).json()) as any;
    const h = { authorization: `Bearer ${token}` };
    expect((await send('/api/me', { ...profile, allergens: [] }, h, 'PUT')).status).toBe(403);
    expect((await send('/api/tokens', {}, h)).status).toBe(403);
    expect(await (await w.request('/api/me', { headers: h })).json()).toMatchObject({ user: { allergens: ['peanut'] } });
  });
  it('explains a bad character instead of failing', async () => {
    const { token } = await w.user();
    expect((await send('/api/cart/items', { dish_id: 'D\u0000' }, { authorization: `Bearer ${token}` })).status).toBe(400);
  });
  it('needs a login', async () => {
    for (const p of ['/api/me', '/api/cart', '/api/orders', '/api/restaurants']) expect((await w.request(p)).status).toBe(401);
  });
  it('signs up, logs in, and applies the same rules as MCP', async () => {
    const email = `t${Date.now()}@example.com`;
    const up = await send('/api/auth/signup', { ...profile, email, password: 'correct horse' });
    expect(up.status).toBe(200);
    expect(await up.json()).toMatchObject({ user: { allergens: ['peanut'], address: '12 Hill Road, Bandra' } });
    expect((await send('/api/auth/signup', { ...profile, email, password: 'correct horse' })).status).toBe(409);
    expect((await send('/api/auth/login', { email, password: 'wrong wrong' })).status).toBe(401);
    const cookie = (await send('/api/auth/login', { email, password: 'correct horse' })).headers.get('set-cookie')!;
    expect(cookie).toMatch(/HttpOnly/i);
    const h = { cookie: cookie.split(';')[0]! };
    const { d } = await w.dish({ city: 'Mumbai', name: 'Bhel Puri' });
    const blocked = await send('/api/cart/items', { dish_id: d.id }, h);
    expect(blocked.status).toBe(422);
    expect(await blocked.json()).toMatchObject({ error: { code: 'DISH_BLOCKED' } });
    const ok = (await w.dish({ city: 'Mumbai', name: 'Idli Sambar' })).d;
    expect((await send('/api/cart/items', { dish_id: ok.id, quantity: 2 }, h)).status).toBe(200);
    expect((await send('/api/orders', { confirmation_id: 'nope' }, h)).status).toBe(404);
    const { confirmation_id } = (await (await send('/api/orders/preview', {}, h)).json()) as any;
    const placed = await send('/api/orders', { confirmation_id }, h);
    expect(placed.status).toBe(201);
    const list = (await (await w.request('/api/restaurants?veg=true&max_price=200&cuisine=Healthy', { headers: h })).json()) as any;
    expect(list.restaurants.length).toBeGreaterThan(0);
    await send('/api/auth/logout', {}, h);
    expect((await w.request('/api/me', { headers: h })).status).toBe(401);
  });
});
