import { createApp } from './app.ts';
import { connect, runMigrations } from './db/client.ts';
import { seed } from './db/seed.ts';
import { systemClock } from './domain/hours.ts';
import { GenieConfig } from './genie/genie.controller.ts';
import { llmFromEnv } from './genie/llm.ts';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set. Copy .env.example to .env and fill it in.');
if (!/^postgres(ql)?:\/\//.test(url)) throw new Error('DATABASE_URL must be a Postgres URL (postgres://... or postgresql://...). For a local database run: npm run db:local');
const port = Number(process.env.PORT || 3000);

const { db, pool } = connect(url);
await runMigrations(db);
console.log(await seed(db));

const genie = new GenieConfig();
genie.llm = llmFromEnv();
genie.mcpUrl = `http://127.0.0.1:${port}/mcp`;
console.log(genie.llm ? `Genie uses ${genie.llm.name}` : 'Genie is off: no LLM key set. The API and MCP server work without one.');

const app = await createApp({ db, clock: systemClock, simSecondsPerMinute: Number(process.env.SIM_SECONDS_PER_MINUTE || 6) }, genie);
await app.listen(port, '0.0.0.0');
console.log(`listening on http://localhost:${port}`);

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, async () => { await app.close(); await pool.end(); process.exit(0); });
}
