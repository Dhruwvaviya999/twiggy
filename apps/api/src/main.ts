import { boot } from './boot.ts';

const port = Number(process.env.PORT || 3000);
const { app, pool } = await boot(`http://127.0.0.1:${port}/mcp`);
await app.listen(port, '0.0.0.0');
console.log(`listening on http://localhost:${port}`);

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, async () => { await app.close(); await pool.end(); process.exit(0); });
}
