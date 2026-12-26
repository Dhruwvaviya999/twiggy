import { Controller, Get, Param, Query } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser, ZodPipe } from '../common/http.ts';
import { DIETS } from '../domain/diet.ts';
import type { User } from '../users/users.service.ts';
import { CatalogService } from './catalog.service.ts';

const num = z.coerce.number().optional();
const Search = z.strictObject({
  query: z.string().max(120).optional(), cuisine: z.string().max(40).optional(), diet: z.enum(DIETS).optional(), veg: z.enum(['true', 'false']).optional(),
  max_price: num, min_rating: num, max_eta_minutes: num, min_spice: num, max_spice: num,
  sort: z.enum(['best', 'rating', 'price', 'eta']).optional(), limit: z.coerce.number().int().min(1).max(20).optional(),
});

@Controller('api/restaurants')
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  search(@CurrentUser() user: User, @Query(new ZodPipe(Search)) { veg, ...q }: z.output<typeof Search>) {
    return this.catalog.searchRestaurants(user, { ...q, diet: q.diet ?? (veg === 'true' ? 'veg' : undefined) });
  }

  @Get(':id/menu')
  menu(@CurrentUser() user: User, @Param('id') id: string) { return this.catalog.getMenu(user, id); }
}
