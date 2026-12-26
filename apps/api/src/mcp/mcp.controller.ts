import { All, Controller, Req, Res, type OnApplicationShutdown } from '@nestjs/common';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, OAuthError, OAuthErrorCode, requireBearerAuth } from '@modelcontextprotocol/server';
import type { Request, Response } from 'express';
import { CartService } from '../cart/cart.service.ts';
import { CatalogService } from '../catalog/catalog.service.ts';
import { Public } from '../common/http.ts';
import { OrdersService } from '../orders/orders.service.ts';
import { UsersService, type User } from '../users/users.service.ts';
import { buildMcpServer } from './mcp-server.ts';

/**
 * Streamable HTTP endpoint. The SDK builds a fresh server per request, bound to the one user the bearer token belongs to.
 * "Public" only skips the web login guard: `gate` below refuses every request without a valid bearer token, and ignores cookies.
 */
@Public()
@Controller('mcp')
export class McpController implements OnApplicationShutdown {
  private readonly handler;
  private readonly node;

  constructor(users: UsersService, catalog: CatalogService, cart: CartService, orders: OrdersService) {
    const handler = createMcpHandler(({ authInfo }) => buildMcpServer({ catalog, cart, orders }, authInfo!.extra!.user as User));
    const gate = requireBearerAuth({
      verifier: {
        async verifyAccessToken(token) {
          const found = await users.authenticate(token);
          if (!found) throw new OAuthError(OAuthErrorCode.InvalidToken, 'Unknown or expired token. Get a new one from the Twiggy Genie web app or POST /api/eval/token.');
          return { token, clientId: found.user.id, scopes: ['mcp'], expiresAt: Math.floor(found.expiresAt.getTime() / 1000), extra: { user: found.user } };
        },
      },
    });
    this.handler = handler;
    this.node = toNodeHandler({
      async fetch(request, options) {
        const auth = await gate(request);
        return auth instanceof globalThis.Response ? auth : handler.fetch(request, { ...options, authInfo: auth });
      },
    });
  }

  @All()
  async serve(@Req() req: Request, @Res() res: Response) { await this.node(req, res, req.body); }

  async onApplicationShutdown() { await this.handler.close(); }
}
