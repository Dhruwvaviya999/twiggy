import {
  Catch, createParamDecorator, HttpException, Injectable, SetMetadata,
  type ArgumentsHost, type CanActivate, type ExceptionFilter, type ExecutionContext, type PipeTransform,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { UsersService, type User } from '../users/users.service.ts';
import { AppError, asAppError } from './context.ts';
import { Limiter } from './limiter.ts';

export type AuthedRequest = Request & { user: User; token: string };

const PUBLIC = 'twiggy:public', OWNER = 'twiggy:owner', LIMIT = 'twiggy:limit';
/** Routes need a login unless they say otherwise. */
export const Public = () => SetMetadata(PUBLIC, true);
/** Refuses every token meant for an assistant or a script (`mcp`, `eval`), so an assistant cannot edit away an allergy or make more tokens. */
export const NotForAssistants = () => SetMetadata(OWNER, true);
/** `total` caps all callers together, because X-Forwarded-For can be forged. */
export const RateLimit = (perMinute: number, total: number) => SetMetadata(LIMIT, { each: new Limiter(perMinute, 60_000), all: new Limiter(total, 60_000) });

export const CurrentUser = createParamDecorator((_: unknown, c: ExecutionContext): User => c.switchToHttp().getRequest<AuthedRequest>().user);
export const Token = createParamDecorator((_: unknown, c: ExecutionContext): string => c.switchToHttp().getRequest<AuthedRequest>().token);

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(c: ExecutionContext): boolean {
    const limit = this.reflector.get<{ each: Limiter; all: Limiter } | undefined>(LIMIT, c.getHandler());
    if (!limit) return true;
    const req = c.switchToHttp().getRequest<Request>();
    const ip = req.header('x-forwarded-for')?.split(',')[0]?.trim() || req.ip || 'unknown';
    const wait = limit.each.take(ip) || limit.all.take('all');
    if (!wait) return true;
    c.switchToHttp().getResponse<Response>().setHeader('Retry-After', String(wait));
    throw new AppError('RATE_LIMITED', 'Too many requests.', `Try again in ${wait} seconds.`, 429);
  }
}

/** The only place that decides who the caller is: the session cookie, or a bearer token for scripts. */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly users: UsersService) {}

  async canActivate(c: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC, [c.getHandler(), c.getClass()])) return true;
    const req = c.switchToHttp().getRequest<AuthedRequest>();
    const token = /^Bearer (\S+)$/i.exec(req.header('authorization') ?? '')?.[1] ?? (req.cookies as Record<string, string>)?.session;
    const found = token ? await this.users.authenticate(token) : null;
    if (!found) throw new AppError('UNAUTHENTICATED', 'You are not logged in.', 'Log in, or send a valid bearer token.', 401);
    if (found.kind !== 'session' && this.reflector.get<boolean>(OWNER, c.getHandler())) throw new AppError('NOT_ALLOWED', 'This token cannot change the profile or make other tokens.', 'Do it in the web app, or get a new eval token with the profile you need.', 403);
    req.user = found.user;
    req.token = token!;
    return true;
  }
}

export class ZodPipe<S extends z.ZodType> implements PipeTransform<unknown, z.output<S>> {
  private readonly schema: S;
  constructor(schema: S) { this.schema = schema; }

  transform(raw: unknown): z.output<S> {
    const r = this.schema.safeParse(raw ?? {});
    if (r.success) return r.data;
    throw new AppError('BAD_REQUEST', r.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '), 'Fix these fields and send the request again.', 400);
  }
}

/** Every error leaves the API in one shape: what went wrong, and what to do next. */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const e = asAppError(error);
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) { res.end(); return; }
    if (e instanceof AppError) { res.status(e.status).json({ error: { code: e.code, message: e.message, next: e.next } }); return; }
    if (e instanceof HttpException) {
      const status = e.getStatus();
      res.status(status).json({ error: { code: status === 404 ? 'NOT_FOUND' : 'BAD_REQUEST', message: e.message, next: 'Check the path, method and body.' } });
      return;
    }
    console.error(e);
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on our side.', next: 'Try again.' } });
  }
}

/** Server-Sent Events. Writing after the browser left is a no-op. */
export function openSse(res: Response) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  let open = true;
  res.on('close', () => { open = false; });
  return {
    get open() { return open; },
    send: (event: string, data: unknown) => { if (open) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); },
    end: () => { if (open) res.end(); },
  };
}
