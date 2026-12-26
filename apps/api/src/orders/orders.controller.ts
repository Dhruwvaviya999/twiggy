import { Body, Controller, Get, HttpCode, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { CurrentUser, openSse, ZodPipe } from '../common/http.ts';
import { Limits } from '../common/schemas.ts';
import type { User } from '../users/users.service.ts';
import { OrdersService } from './orders.service.ts';

const Preview = z.strictObject(Limits);
const Place = z.strictObject({ confirmation_id: z.string().max(100), confirmed_total: z.number().int().optional() });

@Controller('api/orders')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @HttpCode(200) @Post('preview')
  preview(@CurrentUser() user: User, @Body(new ZodPipe(Preview)) b: z.output<typeof Preview>) { return this.orders.previewOrder(user.id, b); }

  @Post()
  place(@CurrentUser() user: User, @Body(new ZodPipe(Place)) b: z.output<typeof Place>) { return this.orders.placeOrder(user.id, b); }

  @Get()
  async list(@CurrentUser() user: User) { return { orders: await this.orders.listOrders(user.id) }; }

  /** Pushes the user's recent orders whenever a status changes. */
  @Get('stream')
  async stream(@CurrentUser() user: User, @Res() res: Response) {
    const sse = openSse(res);
    let last: string | null = null, idle = 0;
    while (sse.open) {
      const list = await this.orders.listOrders(user.id, 5).catch(() => null); // a database blip must not end the stream
      const key: string | null = list?.map((o) => o.order_id + o.status).join() ?? last;
      if (list && key !== last) { last = key; idle = 0; sse.send('orders', list); } else if (++idle % 5 === 0) sse.send('ping', null);
      await sleep(list?.some((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED') ? 3000 : 6000);
    }
  }

  @Get(':id')
  track(@CurrentUser() user: User, @Param('id') id: string) { return this.orders.trackOrder(user.id, id); }

  @HttpCode(200) @Post(':id/cancel')
  cancel(@CurrentUser() user: User, @Param('id') id: string) { return this.orders.cancelOrder(user.id, id); }
}
