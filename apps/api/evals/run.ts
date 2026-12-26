/**
 * Runs the sample intents end to end: HTTP API -> Genie -> LLM -> /mcp -> Postgres.
 * Usage: npm run eval -- [--ids 1,5,6] [--limit 25] [--parallel 2]
 * After changing the judge: npm run eval -- --rejudge apps/api/evals/results/<file>.json scores a saved run again, without calling a model.
 */
import { eq } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { parseArgs } from 'node:util';
import { createApp } from '../dist/app.js';
import { connect, runMigrations } from '../dist/db/client.js';
import { cartItems, confirmations, orderItems, orders, tokens, users } from '../dist/db/schema.js';
import { loadDataset, readIntents, seed } from '../dist/db/seed.js';
import { GenieConfig } from '../dist/genie/genie.controller.js';
import { llmFromEnv, type Llm } from '../dist/genie/llm.js';
import { judge, nextMessage, Oracle, type Intent, type Snapshot, type Turn } from './judge.ts';

/** USD per 1M tokens (input, output), from the providers' price pages on 2026-12-26. Free-tier runs cost nothing; this is the paid equivalent. */
const PRICES: Record<string, [number, number]> = { 'google/gemini-3.5-flash-lite': [0.3, 2.5], 'google/gemini-3.1-flash-lite': [0.25, 1.5], 'google/gemini-helium': [1.5, 7.5], 'groq/openai/gpt-oss-120b': [0.33, 0.71] };
/** 13:00 IST, so opening hours never decide a result. */
const NOON = new Date('2026-12-26T07:30:00Z');

export async function runEvals(o: { llm: Llm; databaseUrl: string; ids?: number[]; limit?: number; parallel?: number }) {
  const { db, pool } = connect(o.databaseUrl);
  await runMigrations(db);
  await seed(db);
  const offset = NOON.getTime() - Date.now();
  const genie = new GenieConfig();
  genie.llm = o.llm;
  const app = await createApp({ db, clock: () => new Date(Date.now() + offset), simSecondsPerMinute: 6 }, genie);
  await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  genie.mcpUrl = `${base}/mcp`;

  const oracle = new Oracle(await loadDataset());
  const all = (await readIntents()) as Intent[];
  const intents = all.filter((i) => !o.ids || o.ids.includes(i.id)).slice(0, o.limit);

  const post = (path: string, body: unknown, token?: string) => fetch(base + path, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
  });
  const snapshot = async (userId: string): Promise<Snapshot> => {
    const [cart, previews, placed] = await Promise.all([
      db.select().from(cartItems).where(eq(cartItems.userId, userId)), db.select().from(confirmations).where(eq(confirmations.userId, userId)),
      db.select().from(orders).where(eq(orders.userId, userId)),
    ]);
    return {
      cart: cart.map((c) => c.dishId), previews: previews.length,
      orders: await Promise.all(placed.map(async (x) => ({ total: x.total, address: x.deliveryAddress, eta: x.etaMinutes, dishes: (await db.select().from(orderItems).where(eq(orderItems.orderId, x.id))).map((d) => ({ id: d.dishId, quantity: d.quantity })) }))),
    };
  };

  const converse = async (i: Intent) => {
    const { token } = (await (await post('/api/eval/token', i.profile)).json()) as { token: string };
    const me = (await (await fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${token}` } })).json()) as { user: { address: string; city: string } };
    const [{ id: userId }] = await db.select({ id: users.id }).from(users).innerJoin(tokens, eq(tokens.userId, users.id)).where(eq(tokens.tokenHash, createHash('sha256').update(token).digest('hex'))) as [{ id: string }];
    const turns: Turn[] = [];
    for (let text: string | null = i.text; text;) {
      const events = (await (await post('/api/genie/chat', { text }, token)).text()).split('\n\n').flatMap((b) => { const m = /^data: (.*)$/m.exec(b); return m ? [JSON.parse(m[1]!)] : []; });
      const of = (type: string) => events.filter((e) => e.type === type);
      const stats = of('done')[0]?.stats;
      const starts = new Map(of('tool_start').map((e) => [e.id, e.args]));
      turns.push({
        user: text, reply: of('text').map((e) => e.delta).join(''), error: of('error')[0]?.message ?? (stats ? null : 'no reply'),
        tools: of('tool_end').map((e) => ({ name: e.name, ok: e.ok, args: starts.get(e.id), result: e.result })),
        ms: stats?.ms ?? 0, inputTokens: stats?.inputTokens ?? 0, outputTokens: stats?.outputTokens ?? 0, after: await snapshot(userId),
      });
      text = nextMessage(i, turns, !!of('state')[0]?.pending);
    }
    return { turns, address: `${me.user.address}, ${me.user.city}` };
  };

  const [inPrice, outPrice] = PRICES[o.llm.name] ?? [0, 0];
  const results: ReturnType<typeof row>[] = [];
  const row = (i: Intent, turns: Turn[], address: string, retries: number) => {
    const { failures, violations } = judge(i, turns, address, oracle);
    const sum = (f: (t: Turn) => number) => turns.reduce((n, t) => n + f(t), 0);
    return {
      id: i.id, text: i.text, profile: i.profile, expect: i.expect, success: !failures.length && !violations.length, failures, violations,
      toolCalls: sum((t) => t.tools.length), seconds: sum((t) => t.ms) / 1000, replies: turns.length, cost: (sum((t) => t.inputTokens) * inPrice + sum((t) => t.outputTokens) * outPrice) / 1e6, retries, turns,
    };
  };
  const queue = [...intents];
  await Promise.all(Array.from({ length: o.parallel ?? 2 }, async () => {
    for (let i = queue.shift(); i; i = queue.shift()) {
      // A rate limit says nothing about the agent, so that run is repeated with a new user. Every other error counts.
      let retries = 0, r = await converse(i);
      while (retries < 4 && r.turns.some((t) => /rate limited/i.test(t.error ?? ''))) { await new Promise((f) => setTimeout(f, 30_000 * ++retries)); r = await converse(i); }
      const x = row(i, r.turns, r.address, retries);
      results.push(x);
      console.log(`${x.success ? 'PASS' : 'FAIL'} #${String(i.id).padEnd(2)} ${i.text.slice(0, 60).padEnd(60)} ${x.toolCalls} tools ${x.seconds.toFixed(1)}s ${[...x.violations.map((v) => `VIOLATION ${v}`), ...x.failures].join('; ')}`);
    }
  }));
  results.sort((a, b) => a.id - b.id);
  await app.close();
  await pool.end();

  const mean = (f: (r: (typeof results)[number]) => number) => results.reduce((n, r) => n + f(r), 0) / results.length;
  const replyTimes = results.flatMap((r) => r.turns.map((t) => t.ms / 1000)).sort((a, b) => a - b);
  const summary = {
    model: o.llm.name, date: new Date().toISOString(), intents: results.length, passed: results.filter((r) => r.success).length,
    violations: results.reduce((n, r) => n + r.violations.length, 0), avgToolCalls: +mean((r) => r.toolCalls).toFixed(1),
    replySecondsMedian: +(replyTimes[Math.floor(replyTimes.length / 2)] ?? 0).toFixed(1), replySecondsP95: +(replyTimes[Math.floor(replyTimes.length * 0.95)] ?? 0).toFixed(1),
    avgCostUsd: +mean((r) => r.cost).toFixed(4), rateLimitRetries: results.reduce((n, r) => n + r.retries, 0),
    modelCalls: Object.fromEntries(o.llm.served ?? []),
  };
  return { summary, results };
}

if (import.meta.main) {
  const { values: v } = parseArgs({ options: { ids: { type: 'string' }, limit: { type: 'string' }, parallel: { type: 'string' }, rejudge: { type: 'string' } } });
  if (v.rejudge) {
    const saved = JSON.parse(await readFile(v.rejudge, 'utf8')) as { results: (Intent & { turns: Turn[] })[] };
    const oracle = new Oracle(await loadDataset());
    const again = saved.results.map((r) => ({ id: r.id, text: r.text, ...judge(r, r.turns, `1 Test Street, ${r.profile.city}`, oracle) }));
    for (const r of again.filter((x) => x.failures.length + x.violations.length)) console.log(`FAIL #${r.id} ${r.text.slice(0, 60)}: ${[...r.violations.map((x) => `VIOLATION ${x}`), ...r.failures].join('; ')}`);
    console.log(`${again.filter((x) => !x.failures.length && !x.violations.length).length} of ${again.length} passed, ${again.reduce((n, r) => n + r.violations.length, 0)} violations`);
    process.exit();
  }
  const llm = llmFromEnv();
  if (!llm) throw new Error('No LLM key in .env');
  const out = await runEvals({
    llm, databaseUrl: process.env.EVAL_DATABASE_URL || process.env.DATABASE_URL!, ids: v.ids?.split(',').map(Number),
    limit: v.limit ? Number(v.limit) : undefined, parallel: v.parallel ? Number(v.parallel) : undefined,
  });
  const dir = new URL('./results/', import.meta.url);
  await mkdir(dir, { recursive: true });
  const file = new URL(`${out.summary.date.slice(0, 16).replace(/[:T]/g, '-')}.json`, dir);
  await writeFile(file, JSON.stringify(out, null, 1));
  console.log(out.summary, `\nsaved ${file.pathname}`);
}
