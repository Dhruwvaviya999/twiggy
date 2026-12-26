import type { IncomingMessage, ServerResponse } from 'node:http';
import { boot } from './boot.ts';

/**
 * The same app as one Vercel Function. Nothing listens on a port here, so Genie reaches /mcp through the public address,
 * exactly like any other MCP client. The production domain is used because Vercel can put a login in front of the others.
 */
const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;

async function start() {
  const { app } = await boot(process.env.MCP_URL || `https://${host}/mcp`);
  await app.init();
  return app.getHttpAdapter().getInstance() as (req: IncomingMessage, res: ServerResponse) => void;
}
let ready: ReturnType<typeof start> | undefined;

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  // A failed start, such as a database that is still waking up, is tried again on the next request.
  ready ??= start().catch((e) => { ready = undefined; throw e; });
  (await ready)(req, res);
}
