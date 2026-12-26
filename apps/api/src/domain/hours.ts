export type Clock = () => Date;
export const systemClock: Clock = () => new Date();

const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const istTime = (d: Date) => fmt.format(d);

const toMin = (h: string, m: string) => Number(h) * 60 + Number(m);

/** Open right now? "18:00-02:00" runs past midnight. Unreadable hours count as closed. */
export function openState(r: { isOpen: boolean; openHours: string }, now: Date): { open: boolean; reason: string | null } {
  if (!r.isOpen) return { open: false, reason: 'is closed and not taking orders today' };
  const m = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(r.openHours);
  if (!m) return { open: false, reason: 'has no readable opening hours, so it is treated as closed' };
  const from = toMin(m[1]!, m[2]!), to = toMin(m[3]!, m[4]!);
  const [h, min] = istTime(now).split(':');
  const t = toMin(h!, min!);
  const open = from <= to ? t >= from && t < to : t >= from || t < to;
  return open ? { open, reason: null } : { open, reason: `is closed right now (${istTime(now)} IST). It is open ${r.openHours}` };
}
