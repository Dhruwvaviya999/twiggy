import { istTime } from '../domain/hours.ts';
import type { OrdersService } from '../orders/orders.service.ts';
import type { User } from '../users/users.service.ts';

/** Starter prompts for the time of day, plus the user's usual. No LLM involved. */
export async function suggestions(orders: OrdersService, now: Date, user: User): Promise<string[]> {
  const hour = Number(istTime(now).slice(0, 2));
  const veg = user.diet !== 'nonveg';
  const byTime = hour < 11 ? ['A light South Indian breakfast', 'Something quick, within 30 minutes']
    : hour < 16 ? ['A healthy lunch under ₹300', veg ? 'Paneer something for lunch' : 'Chicken biryani for two']
      : hour < 19 ? ['Evening chaat under ₹200', 'Something sweet under ₹150']
        : hour < 23 ? ['Something spicy for dinner, under ₹400', veg ? 'Dal and rice for two' : 'Butter chicken for two']
          : ['What is still open?', 'A late-night snack under ₹250'];
  const { usual } = await orders.usualOrders(user);
  const u = usual.find((x) => !x.blocked_reason && x.restaurant_open_now);
  return [...(u ? [`My usual ${u.name} from ${u.restaurant}`] : []), ...byTime, 'Order something spicy under ₹300 that arrives in 30 minutes'].slice(0, 4);
}
