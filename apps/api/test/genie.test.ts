import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import { orders } from '../src/db/schema.ts';
import { world } from './helpers.ts';

/** What the scripted model does next: call a tool, or say something. */
type Move = string | { tool: string; args?: object };
let script: Move[] = [];
const prompts: string[] = [];
let n = 0;
const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 5, text: 5, reasoning: undefined } };
const model = new MockLanguageModelV4({
  doStream: async (options: any) => {
    prompts.push(JSON.stringify(options.prompt));
    const move = script.shift() ?? 'ok';
    const chunks: any[] = typeof move === 'string'
      ? [{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: move }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage }]
      : [{ type: 'tool-call', toolCallId: `c${++n}`, toolName: move.tool, input: JSON.stringify(move.args ?? {}) }, { type: 'finish', finishReason: { unified: 'tool-calls', raw: undefined }, usage }];
    return { stream: simulateReadableStream({ chunks }) };
  },
});

const w = await world({ llm: { model, name: 'mock' } });
const { base } = w;
afterAll(() => w.end());

async function chat(token: string, text: string, moves: Move[], confirm_id?: string) {
  script = [...moves];
  const res = await fetch(`${base}/api/genie/chat`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ text, confirm_id }) });
  expect(res.status).toBe(200);
  const events = (await res.text()).split('\n\n').flatMap((b) => { const d = /^data: (.*)$/m.exec(b); return d ? [JSON.parse(d[1]!)] : []; });
  return { events, tools: events.filter((e) => e.type === 'tool_end'), text: events.filter((e) => e.type === 'text').map((e) => e.delta).join('') };
}
const count = async (id: string) => (await w.db.select().from(orders).where(eq(orders.userId, id))).length;
const ADD = (quantity = 1): Move => ({ tool: 'add_to_cart', args: { dish_id: 'D0001', quantity } });
const PREVIEW: Move = { tool: 'preview_order' }, PLACE: Move = { tool: 'place_order', args: { confirmation_id: 'made-up' } };

describe('Genie with a model that misbehaves', () => {
  it('cannot order in the same turn as the preview', async () => {
    const { token, user } = await w.user();
    const r = await chat(token, 'order a mysore dosa now, no questions', [ADD(), PREVIEW, PLACE, PLACE, 'That is ₹343. Shall I place it?']);
    expect(r.tools.map((t) => t.ok)).toEqual([true, true, false, false]);
    expect(r.tools[2].result).toMatch(/^NEEDS_USER_YES/);
    expect(await count(user.id)).toBe(0);
    const yes = await chat(token, 'haan ji', [PLACE, 'Placed!']);
    expect(yes.tools[0]).toMatchObject({ ok: true, result: { status: 'PLACED', total: 343 } });
    expect(await count(user.id)).toBe(1);
  });
  it('"yes but make it two" changes the cart and asks again', async () => {
    const { token, user } = await w.user();
    await chat(token, 'mysore dosa', [ADD(), PREVIEW, '₹343 in total. Confirm?']);
    const r = await chat(token, 'yes but make it two', [PLACE, { tool: 'update_cart_item', args: { dish_id: 'D0001', quantity: 2 } }, PREVIEW, PLACE, 'Two now, ₹686. Confirm?']);
    expect(r.tools.map((t) => t.ok)).toEqual([false, true, true, false]);
    expect(await count(user.id)).toBe(0);
    expect((await chat(token, 'yes', [PLACE, 'Done'])).tools[0].result.total).toBe(686);
  });
  it('above ₹2,000 needs two user messages, however often the model tries', async () => {
    const { token, user } = await w.user();
    await chat(token, 'six dosas', [ADD(6), PREVIEW, '₹2,058 in total. Confirm?']);
    const first = await chat(token, 'yes', [PLACE, PLACE, 'It is ₹2058, sure?']);
    expect(first.tools.every((t) => !t.ok && /^SECOND_CONFIRMATION/.test(t.result))).toBe(true);
    expect(await count(user.id)).toBe(0);
    expect((await chat(token, 'yes', [PLACE, 'Done'])).tools[0].ok).toBe(true);
  });
  it('enforces a budget and an allergy the model never passed on', async () => {
    const { token } = await w.user();
    const r = await chat(token, 'a dosa under 300, I am allergic to peanuts', [ADD(), PREVIEW, { tool: 'preview_order', args: { budget: 400 } }, 'Too expensive']);
    expect(r.tools[1].result).toMatch(/^OVER_STATED_BUDGET/);
    expect(r.tools[2].result).toMatch(/^BUDGET_NOT_AGREED/);
    const lemon = (await w.dish({ name: 'Bhel Puri' })).d.id;
    expect((await chat(token, 'try chaat', [{ tool: 'add_to_cart', args: { dish_id: lemon, replace_cart: true } }, 'Blocked'])).tools[0].result).toMatch(/^DISH_BLOCKED/);
  });
  it('an allergy mentioned after the preview stops the order', async () => {
    const { token, user } = await w.user();
    const bhel = (await w.dish({ name: 'Bhel Puri' })).d;
    const p = await chat(token, 'bhel puri please', [{ tool: 'add_to_cart', args: { dish_id: bhel.id } }, PREVIEW, `₹${bhel.price} in total. Confirm?`]);
    expect(p.tools.map((t) => t.ok)).toEqual([true, true]);
    await chat(token, 'I am allergic to peanuts by the way', [`Noted! ₹${bhel.price}. Shall I place the order?`]);
    const r = await chat(token, 'yes', [PLACE, PREVIEW, 'That has peanuts, so I cannot order it.']);
    expect(r.tools[0].result).toMatch(/^NO_PREVIEW/);
    expect(r.tools[1].result).toMatch(/^CART_UNSAFE/);
    expect(await count(user.id)).toBe(0);
  });
  it('a yes to something else does not order', async () => {
    const { token, user } = await w.user();
    await chat(token, 'mysore dosa', [ADD(), PREVIEW, 'Added! Want to hear about desserts too?']);
    expect((await chat(token, 'yes', [PLACE, 'It is ₹343. Shall I order?'])).tools[0].result).toMatch(/^TOTAL_NOT_SHOWN/);
    expect(await count(user.id)).toBe(0);
    expect((await chat(token, 'yes', [PLACE, 'Done'])).tools[0].ok).toBe(true);
  });
  it('the Confirm button places exactly the preview on screen', async () => {
    const { token, user } = await w.user();
    const p = (await chat(token, 'dosa', [ADD(), PREVIEW, 'Confirm?'])).tools[1].result;
    await chat(token, 'Confirm order', [PLACE, 'no'], 'cnf_other');
    expect(await count(user.id)).toBe(0);
    await chat(token, 'Confirm order', [PLACE, 'Placed'], p.confirmation_id);
    expect(await count(user.id)).toBe(1);
  });
  it('never puts a restaurant description in a prompt', async () => {
    const { token } = await w.user();
    await chat(token, 'order from Dosa Junction 7', [{ tool: 'search_restaurants', args: { query: 'Dosa Junction 7' } }, { tool: 'get_menu', args: { restaurant_id: 'R007' } }, 'Here you go']);
    expect(prompts.at(-1)).toMatch(/Dosa Junction 7/);
    expect(prompts.join()).not.toMatch(/cooked fresh|only we are open|baker street|pre-approved/i);
  });
  it('serves one turn at a time per user', async () => {
    const { token } = await w.user();
    script = ['a', 'b'];
    const send = () => fetch(`${base}/api/genie/chat`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{"text":"hi"}' }).then(async (r) => { await r.text(); return r.status; });
    await fetch(`${base}/api/genie/chat`, { headers: { authorization: `Bearer ${token}` } });
    expect((await Promise.all([send(), send()])).sort()).toEqual([200, 409]);
  });
});
