import { Body, Controller, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser, ZodPipe } from '../common/http.ts';
import { Limits } from '../common/schemas.ts';
import type { User } from '../users/users.service.ts';
import { CartService, MAX_QUANTITY } from './cart.service.ts';

const Add = z.strictObject({ dish_id: z.string().max(20), quantity: z.number().int().min(1).max(MAX_QUANTITY).default(1), replace_cart: z.boolean().optional(), ...Limits });
const SetQuantity = z.strictObject({ quantity: z.number().int().min(0).max(MAX_QUANTITY) });

@Controller('api/cart')
export class CartController {
  constructor(private readonly cart: CartService) {}

  @Get()
  view(@CurrentUser() user: User) { return this.cart.viewCart(user.id); }

  @HttpCode(200) @Post('items')
  add(@CurrentUser() user: User, @Body(new ZodPipe(Add)) b: z.output<typeof Add>) { return this.cart.addToCart(user.id, b); }

  @Put('items/:dishId')
  set(@CurrentUser() user: User, @Param('dishId') dishId: string, @Body(new ZodPipe(SetQuantity)) b: z.output<typeof SetQuantity>) {
    return this.cart.setQuantity(user.id, dishId, b.quantity);
  }
}
