import { Controller, Get, Global, Module, type DynamicModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { CartController } from './cart/cart.controller.ts';
import { CartService } from './cart/cart.service.ts';
import { CatalogController } from './catalog/catalog.controller.ts';
import { CatalogService } from './catalog/catalog.service.ts';
import { Ctx } from './common/context.ts';
import { AuthGuard, ErrorFilter, Public, RateLimitGuard } from './common/http.ts';
import { GenieConfig, GenieController } from './genie/genie.controller.ts';
import { McpController } from './mcp/mcp.controller.ts';
import { OrdersController } from './orders/orders.controller.ts';
import { OrdersService } from './orders/orders.service.ts';
import { UsersController } from './users/users.controller.ts';
import { UsersService } from './users/users.service.ts';

@Controller('healthz')
class HealthController {
  @Public() @Get()
  health() { return { ok: true, version: (process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.RENDER_GIT_COMMIT ?? 'dev').slice(0, 7) }; }
}

/** Provides the database, the clock and the model settings. Tests pass their own. */
@Global()
@Module({})
class CoreModule {
  static with(ctx: Ctx, genie: GenieConfig): DynamicModule {
    return { module: CoreModule, providers: [{ provide: Ctx, useValue: ctx }, { provide: GenieConfig, useValue: genie }], exports: [Ctx, GenieConfig] };
  }
}

@Module({ controllers: [UsersController], providers: [UsersService], exports: [UsersService] })
class UsersModule {}

@Module({ controllers: [CatalogController], providers: [CatalogService], exports: [CatalogService] })
class CatalogModule {}

@Module({ controllers: [CartController], providers: [CartService], exports: [CartService] })
class CartModule {}

@Module({ imports: [CartModule], controllers: [OrdersController], providers: [OrdersService], exports: [OrdersService] })
class OrdersModule {}

@Module({ imports: [UsersModule, CatalogModule, CartModule, OrdersModule], controllers: [McpController] })
class McpModule {}

@Module({ imports: [OrdersModule], controllers: [GenieController] })
class GenieModule {}

@Module({})
export class AppModule {
  static with(ctx: Ctx, genie: GenieConfig): DynamicModule {
    return {
      module: AppModule,
      imports: [CoreModule.with(ctx, genie), UsersModule, CatalogModule, CartModule, OrdersModule, McpModule, GenieModule],
      controllers: [HealthController],
      // Guards run in this order, on every route.
      providers: [{ provide: APP_GUARD, useClass: RateLimitGuard }, { provide: APP_GUARD, useClass: AuthGuard }, { provide: APP_FILTER, useClass: ErrorFilter }],
    };
  }
}
