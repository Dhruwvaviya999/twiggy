import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { and, eq } from 'drizzle-orm';
import { createApp } from '../src/app.ts';
import { connect } from '../src/db/client.ts';
import { dishes, restaurants } from '../src/db/schema.ts';
import type { Diet } from '../src/domain/diet.ts';
import type { City } from '../src/domain/geo.ts';
import type { AddressInfo } from 'node:net';
import type { Ctx } from '../src/common/context.ts';
import { GenieConfig } from '../src/genie/genie.controller.ts';
import type { Llm } from '../src/genie/llm.ts';
import { UsersService } from '../src/users/users.service.ts';

export const TEST_DB = process.env.TEST_DATABASE_URL ?? 'postgres://twiggy@127.0.0.1:5433/twiggy_test';

/** 13:00 IST: every restaurant with day hours is open, the 18:00-02:00 ones are closed. */
export const LUNCH = new Date('2026-12-26T07:30:00Z');

/** The whole NestJS app on a real port, with a clock the test controls. */
export async function world(options: { llm?: Llm } = {}) {
  const { db, pool } = connect(TEST_DB);
  let now = LUNCH;
  const ctx: Ctx = { db, clock: () => now, simSecondsPerMinute: 6 };
  const genie = new GenieConfig();
  genie.llm = options.llm ?? null;
  const app = await createApp(ctx, genie);
  await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  genie.mcpUrl = `${base}/mcp`;
  return {
    ctx, db, base,
    request: (path: string, init?: RequestInit) => fetch(base + path, init),
    setTime: (d: Date) => { now = d; },
    advance: (seconds: number) => { now = new Date(now.getTime() + seconds * 1000); },
    end: async () => { await app.close(); await pool.end(); },
    user: (p: { diet?: Diet; allergens?: string[]; city?: City; budget?: number } = {}) =>
      app.get(UsersService).createEvalUser({ diet: 'nonveg', allergens: [], city: 'Bengaluru', ...p }),
    dish: async (where: { city?: City; name: string; openHours?: string; isOpen?: boolean }) => {
      const [row] = await db.select({ d: dishes, r: { id: restaurants.id, name: restaurants.name } }).from(dishes).innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId))
        .where(and(eq(restaurants.city, where.city ?? 'Bengaluru'), eq(dishes.name, where.name), eq(restaurants.isOpen, where.isOpen ?? true),
          eq(restaurants.openHours, where.openHours ?? '10:00-23:00'))).orderBy(dishes.id).limit(1);
      if (!row) throw new Error(`no such dish in the dataset: ${JSON.stringify(where)}`);
      return row;
    },
  };
}
export type World = Awaited<ReturnType<typeof world>>;

/** A real MCP client over real HTTP. */
export async function mcpClient(w: World, token: string, mode: 'auto' | 'legacy' = 'auto') {
  const client = new Client({ name: 'test', version: '1.0.0' }, { versionNegotiation: { mode } });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${w.base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const text = (r.content as { text: string }[])[0]?.text ?? '';
    return { ok: !r.isError, text, data: r.structuredContent as any };
  };
  return { client, call };
}
