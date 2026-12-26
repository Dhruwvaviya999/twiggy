import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { count } from 'drizzle-orm';
import { strFromU8, unzipSync } from 'fflate';
import { z } from 'zod';
import { parseDishAllergens } from '../domain/allergens.ts';
import { parseCity } from '../domain/geo.ts';
import { connect, runMigrations, type Db } from './client.ts';
import { dishes, restaurants } from './schema.ts';

const URL_ = 'https://d2ufls9ug2ki79.cloudfront.net/uploaded/1797832421911-twiggy_genie_v1.zip';
const SHA256 = 'c05d33d4d9099778d618b759b38c6c995690047e83b50cb12ba56ad35ce5c68f';
const CACHE = new URL('../../../../data/twiggy_genie_v1.zip', import.meta.url);

/** Names are the only free text that reaches an assistant, so they must look like names. */
const safeName = z.string().max(60).regex(/^[\p{L}\p{N} '&().,/-]+$/u);

const Restaurant = z.object({
  id: z.string().regex(/^R\d{3,}$/), name: safeName, city: z.string().transform((c, ctx) => {
    const city = parseCity(c);
    if (!city) { ctx.addIssue({ code: 'custom', message: `unknown city ${c}` }); return z.NEVER; }
    return city;
  }),
  cuisine: safeName, description: z.string().optional(), lat: z.number(), lng: z.number(), rating: z.number(),
  open_hours: z.string(), is_open: z.boolean(), price_band: z.number().int(),
});
const Dish = z.object({
  id: z.string().regex(/^D\d{4,}$/), restaurant_id: z.string(), name: safeName, veg_type: z.string(), jain_friendly: z.boolean(),
  spice_level: z.number().int(), allergens: z.unknown(), price: z.number().int().positive(), prep_minutes: z.number().int().nonnegative(), rating: z.number(),
});

export async function loadDataset(): Promise<Record<string, Uint8Array>> {
  let zip: Uint8Array;
  try {
    zip = await readFile(CACHE);
  } catch {
    const res = await fetch(URL_);
    if (!res.ok) throw new Error(`dataset download failed: HTTP ${res.status}`);
    zip = new Uint8Array(await res.arrayBuffer());
    await mkdir(new URL('.', CACHE), { recursive: true }).then(() => writeFile(CACHE, zip)).catch(() => {});
  }
  const sum = createHash('sha256').update(zip).digest('hex');
  if (sum !== SHA256) throw new Error(`dataset checksum mismatch: ${sum}`);
  return unzipSync(zip);
}

const json = (files: Record<string, Uint8Array>, name: string): unknown => {
  const key = Object.keys(files).find((k) => k.endsWith(`/${name}`));
  if (!key) throw new Error(`${name} is not in the dataset archive`);
  return JSON.parse(strFromU8(files[key]!));
};
export const readIntents = async () => json(await loadDataset(), 'intents.json');

export async function seed(db: Db, force = false): Promise<string> {
  const [row] = await db.select({ n: count() }).from(dishes);
  if (row!.n > 0 && !force) return `already seeded (${row!.n} dishes)`;
  const files = await loadDataset();
  const rs = z.array(Restaurant).parse(json(files, 'restaurants.json'));
  const ds = z.array(Dish).parse(json(files, 'dishes.json'));
  await db.transaction(async (tx) => {
    await tx.insert(restaurants).values(rs.map((r) => ({
      id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, untrustedDescription: r.description, lat: r.lat, lng: r.lng,
      rating: r.rating, openHours: r.open_hours, isOpen: r.is_open, priceBand: r.price_band,
    }))).onConflictDoNothing();
    for (let i = 0; i < ds.length; i += 1000) {
      await tx.insert(dishes).values(ds.slice(i, i + 1000).map((d) => ({
        id: d.id, restaurantId: d.restaurant_id, name: d.name, vegType: d.veg_type, jainFriendly: d.jain_friendly, spiceLevel: d.spice_level,
        allergens: parseDishAllergens(d.allergens), price: d.price, prepMinutes: d.prep_minutes, rating: d.rating,
      }))).onConflictDoNothing();
    }
  });
  return `seeded ${rs.length} restaurants and ${ds.length} dishes`;
}

if (import.meta.main) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set');
  const { db, pool } = connect(url);
  await runMigrations(db);
  console.log(await seed(db, process.argv.includes('--force')));
  await pool.end();
}
