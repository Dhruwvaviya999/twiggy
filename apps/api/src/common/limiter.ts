/** Fixed-window counter in memory. On Vercel each instance counts alone, so there it slows abuse down but is not an exact cap. */
export class Limiter {
  private hits = new Map<string, { n: number; reset: number }>();
  private readonly max: number;
  private readonly windowMs: number;
  constructor(max: number, windowMs: number) { this.max = max; this.windowMs = windowMs; }

  /** Seconds to wait, or 0 when allowed. */
  take(key: string): number {
    const now = Date.now();
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.reset <= now) this.hits.delete(k);
    const h = this.hits.get(key);
    if (!h || h.reset <= now) { this.hits.set(key, { n: 1, reset: now + this.windowMs }); return 0; }
    return ++h.n > this.max ? Math.ceil((h.reset - now) / 1000) : 0;
  }
}
