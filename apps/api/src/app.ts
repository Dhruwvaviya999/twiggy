import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AppModule } from './app.module.ts';
import type { Ctx } from './common/context.ts';
import type { GenieConfig } from './genie/genie.controller.ts';

/** /mcp and the eval token use bearer tokens, never cookies, so any origin may call them (browser-based MCP clients need this). */
function openCors(req: Request, res: Response, next: NextFunction) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id, Mcp-Protocol-Version');
  if (req.method !== 'OPTIONS') return next();
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', req.header('access-control-request-headers') ?? 'Authorization, Content-Type');
  res.status(204).end();
}

function securityHeaders(_: Request, res: Response, next: NextFunction) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'none'; object-src 'none'; base-uri 'self'");
  if (process.env.NODE_ENV === 'production') res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  next();
}

export async function createApp(ctx: Ctx, genie: GenieConfig): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.with(ctx, genie), { logger: ['error', 'warn'] });
  app.disable('x-powered-by');
  app.use(securityHeaders, cookieParser());
  app.use(['/mcp', '/api/eval/token'], openCors);
  // The Next.js static export. Its files win over routes only where names match, and no route shares a name.
  const web = fileURLToPath(new URL('../../web/out', import.meta.url));
  if (existsSync(web)) {
    app.useStaticAssets(web, { extensions: ['html'], setHeaders: (res, path) => { if (path.includes('/_next/static/')) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable'); } });
  }
  return app;
}
