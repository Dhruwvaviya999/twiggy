import { Body, Controller, Get, HttpCode, Post, Put, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { CurrentUser, NotForAssistants, Public, RateLimit, Token, ZodPipe } from '../common/http.ts';
import { allergens, budget, city } from '../common/schemas.ts';
import { TRACKED } from '../domain/allergens.ts';
import { DIETS } from '../domain/diet.ts';
import { CITIES } from '../domain/geo.ts';
import { UsersService, type User } from './users.service.ts';

// Strict, so that a misspelt "allergies" is an error and not a user without allergies.
const Profile = z.strictObject({
  name: z.string().trim().min(1).max(60), diet: z.enum(DIETS), allergens, city, area: z.string().max(40).nullish(),
  addressLine: z.string().trim().min(3).max(160), budget,
});
const email = z.string().trim().max(200).pipe(z.email());
const SignUp = Profile.extend({ email, password: z.string().min(8).max(200) });
const LogIn = z.strictObject({ email, password: z.string().max(200) });
const EvalUser = z.strictObject({ diet: z.enum(DIETS), allergens: allergens.default([]), city, budget });
const NewToken = z.strictObject({ label: z.string().trim().min(1).max(40).default('MCP client') });

export const publicUser = (u: User) => ({
  name: u.name, email: u.email, diet: u.diet, allergens: u.allergens, budget: u.defaultBudget, city: u.city, address: u.addressLine,
  untracked_allergens: u.allergens.filter((a) => !(TRACKED as readonly string[]).includes(a)),
});

@Controller('api')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  /** Used by the graders' automated tests. Public on purpose: it only ever creates a new, empty user. */
  @Public() @RateLimit(120, 600) @HttpCode(200) @Post('eval/token')
  async evalToken(@Body(new ZodPipe(EvalUser)) p: z.output<typeof EvalUser>) {
    const { token, expiresAt, user } = await this.users.createEvalUser(p);
    return { token, expires_at: expiresAt.toISOString(), profile: publicUser(user) };
  }

  @Public() @Get('options')
  options() {
    return { diets: DIETS, allergens: TRACKED, cities: Object.fromEntries(Object.entries(CITIES).map(([k, v]) => [k, Object.keys(v.areas)])) };
  }

  @Public() @RateLimit(20, 200) @HttpCode(200) @Post('auth/signup')
  async signUp(@Body(new ZodPipe(SignUp)) b: z.output<typeof SignUp>, @Res({ passthrough: true }) res: Response) {
    return this.startSession(res, await this.users.signUp(b.email, b.password, b));
  }

  @Public() @RateLimit(20, 200) @HttpCode(200) @Post('auth/login')
  async logIn(@Body(new ZodPipe(LogIn)) b: z.output<typeof LogIn>, @Res({ passthrough: true }) res: Response) {
    return this.startSession(res, await this.users.logIn(b.email, b.password));
  }

  @HttpCode(200) @Post('auth/logout')
  async logOut(@Token() token: string, @Res({ passthrough: true }) res: Response) {
    await this.users.revokeToken(token);
    res.clearCookie('session', { path: '/' });
    return { ok: true };
  }

  @Get('me')
  me(@CurrentUser() user: User) { return { user: publicUser(user) }; }

  @NotForAssistants() @Put('me')
  async update(@CurrentUser() user: User, @Body(new ZodPipe(Profile)) p: z.output<typeof Profile>) {
    return { user: publicUser(await this.users.updateProfile(user.id, p)) };
  }

  /** A bearer token for Cursor, Claude Desktop or any other MCP client. */
  @NotForAssistants() @HttpCode(200) @Post('tokens')
  async token(@CurrentUser() user: User, @Body(new ZodPipe(NewToken)) b: z.output<typeof NewToken>) {
    const { token, expiresAt } = await this.users.issueToken(user.id, 'mcp', b.label);
    return { token, expires_at: expiresAt.toISOString() };
  }

  private async startSession(res: Response, user: User) {
    const { token, expiresAt } = await this.users.issueToken(user.id, 'session', 'web');
    res.cookie('session', token, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', expires: expiresAt });
    return { user: publicUser(user) };
  }
}
