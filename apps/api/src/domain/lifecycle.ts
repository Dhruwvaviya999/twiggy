export type OrderStatus = 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';

export type Timeline = {
  placedAt: Date; acceptedAt: Date; preparingAt: Date; outForDeliveryAt: Date; deliveredAt: Date; cancelledAt?: Date | null;
};

/**
 * The simulator: every stage gets its time when the order is placed.
 * One simulated minute lasts `secondsPerMinute` real seconds, so a demo order arrives in a few minutes.
 * PREPARING starts a fixed 60 s after placing, which leaves a real window for cancelling.
 */
export function planTimeline(placedAt: Date, prepMinutes: number, travel: number, secondsPerMinute: number): Timeline {
  const at = (s: number) => new Date(placedAt.getTime() + s * 1000);
  const out = 60 + prepMinutes * secondsPerMinute;
  return { placedAt, acceptedAt: at(20), preparingAt: at(60), outForDeliveryAt: at(out), deliveredAt: at(out + Math.max(1, travel) * secondsPerMinute) };
}

export function statusAt(t: Timeline, now: Date): OrderStatus {
  if (t.cancelledAt) return 'CANCELLED';
  if (now >= t.deliveredAt) return 'DELIVERED';
  if (now >= t.outForDeliveryAt) return 'OUT_FOR_DELIVERY';
  if (now >= t.preparingAt) return 'PREPARING';
  if (now >= t.acceptedAt) return 'ACCEPTED';
  return 'PLACED';
}
