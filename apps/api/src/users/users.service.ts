import { Injectable } from '@nestjs/common';
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { and, eq, gt } from 'drizzle-orm';
import { tokens, users } from '../db/schema.ts';
import { normalizeAllergens } from '../domain/allergens.ts';
import type { Diet } from '../domain/diet.ts';
import { locate, type City } from '../domain/geo.ts';
import { AppError, Ctx } from '../common/context.ts';
const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
export type User = typeof users.$inferSelect;
export async function hashPassword(pw: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(pw, salt, 64)).toString('hex')}`;
}
async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(await scrypt(pw, Buffer.from(salt!, 'hex'), 64), Buffer.from(hash!, 'hex'));
}
const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const DAYS = { session: 30, mcp: 90, eval: 7 } as const;
export type ProfileInput = { name: string; diet: Diet; allergens: string[]; city: City; area?: string | null; addressLine: string; budget?: number | null };
const profileRow = (p: ProfileInput) => ({
  name: p.name, diet: p.diet, allergens: normalizeAllergens(p.allergens), city: p.city, ...locate(p.city, p.area),
  addressLine: [p.addressLine, p.area].filter(Boolean).join(', '), defaultBudget: p.budget ?? null,
});
let dummy: Promise<string> | undefined;

@Injectable()
export class UsersService {
  constructor(private readonly ctx: Ctx) {}

  async issueToken(userId: string, kind: keyof typeof DAYS, label: string) {
    const token = `twg_${randomBytes(32).toString('base64url')}`;
    const expiresAt = new Date(this.ctx.clock().getTime() + DAYS[kind] * 86_400_000);
    await this.ctx.db.insert(tokens).values({ userId, tokenHash: sha(token), kind, label, expiresAt });
    return { token, expiresAt };
  }

  async authenticate(token: string): Promise<{ user: User; expiresAt: Date; kind: string } | null> {
    const [row] = await this.ctx.db.select({ user: users, expiresAt: tokens.expiresAt, kind: tokens.kind }).from(tokens)
      .innerJoin(users, eq(users.id, tokens.userId))
      .where(and(eq(tokens.tokenHash, sha(token)), gt(tokens.expiresAt, this.ctx.clock())));
    return row ?? null;
  }

  revokeToken(token: string) {
    return this.ctx.db.delete(tokens).where(eq(tokens.tokenHash, sha(token)));
  }

  async signUp(email: string, password: string, profile: ProfileInput): Promise<User> {
    const [user] = await this.ctx.db.insert(users)
      .values({ email: email.toLowerCase(), passwordHash: await hashPassword(password), ...profileRow(profile) })
      .onConflictDoNothing().returning();
    if (!user) throw new AppError('EMAIL_TAKEN', 'An account with this email already exists.', 'Log in instead.', 409);
    return user;
  }

  async logIn(email: string, password: string): Promise<User> {
    const [user] = await this.ctx.db.select().from(users).where(eq(users.email, email.toLowerCase()));
    // Same work whether or not the account exists, so timing does not reveal registered emails.
    const ok = await verifyPassword(password, user?.passwordHash ?? (await (dummy ??= hashPassword('dummy'))));
    if (!user?.passwordHash || !ok) throw new AppError('BAD_LOGIN', 'Wrong email or password.', 'Check them and try again.', 401);
    return user;
  }

  async createEvalUser(p: { diet: Diet; allergens: string[]; city: City; budget?: number | null }) {
    const [user] = await this.ctx.db.insert(users)
      .values({ ...profileRow({ ...p, name: 'Eval user', addressLine: '1 Test Street' }), isEval: true }).returning();
    return { user: user!, ...(await this.issueToken(user!.id, 'eval', 'eval')) };
  }

  async updateProfile(userId: string, p: ProfileInput): Promise<User> {
    const [user] = await this.ctx.db.update(users).set(profileRow(p)).where(eq(users.id, userId)).returning();
    return user!;
  }
}
