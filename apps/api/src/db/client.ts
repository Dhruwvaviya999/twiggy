import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import * as schema from './schema.ts';

export function connect(url: string) {
  const pool = new pg.Pool({ connectionString: url, max: 10, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 15_000 });
  // Neon closes idle connections; without a listener that would crash the process.
  pool.on('error', (e) => console.error('idle database connection dropped:', e.message));
  return { db: drizzle(pool, { schema }), pool };
}
export type Db = ReturnType<typeof connect>['db'];
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export const runMigrations = (db: Db) => migrate(db, { migrationsFolder: fileURLToPath(new URL('../../drizzle', import.meta.url)) });
