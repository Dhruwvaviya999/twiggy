import { connect, runMigrations } from '../src/db/client.ts';
import { seed } from '../src/db/seed.ts';
import { TEST_DB } from './helpers.ts';

export default async function () {
  const { db, pool } = connect(TEST_DB);
  await runMigrations(db);
  await seed(db);
  await pool.end();
}
