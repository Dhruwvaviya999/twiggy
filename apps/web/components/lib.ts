export type User = { name: string; email: string | null; diet: string; allergens: string[]; budget: number | null; city: string; address: string; untracked_allergens: string[] };
export type Options = { diets: string[]; allergens: string[]; cities: Record<string, string[]> };
export type CartItem = { dish_id: string; name: string; quantity: number; unit_price: number; line_total: number; veg_type: string; spice_level: number };
export type Cart = {
  restaurant: { restaurant_id: string; name: string } | null; items: CartItem[]; total: number; eta_minutes: number | null;
  budget: number | null; budget_source: 'stated' | 'profile' | null; over_budget: boolean; over_budget_by: number; problems: string[]; notes: string[];
};
export type Preview = Cart & { confirmation_id: string; delivery_address: string; warnings: string[]; requires_extra_confirmation: boolean };
export type Order = {
  order_id: string; status: string; restaurant: { name: string }; items: { name: string; quantity: number }[]; total: number; can_cancel: boolean;
  timeline: { status: string; at: string; reached: boolean }[];
};
export type Pending = { confirmation_id: string; total: number; second: boolean } | null;
export type ToolPart = { type: 'tool'; id: string; name: string; args: unknown; ok?: boolean; ms?: number; result?: unknown };
export type Part = { type: 'text'; text: string } | ToolPart;
export type Entry = { role: 'user'; text: string } | { role: 'assistant'; parts: Part[]; error?: string } | { role: 'status'; text: string };

export class ApiError extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}

async function fail(res: Response): Promise<never> {
  const e = (await res.json().catch(() => null))?.error;
  throw new ApiError(e?.code ?? 'HTTP', e ? `${e.message} ${e.next}` : `The server answered ${res.status}. It may be waking up; try again in a minute.`);
}

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, { method, headers: body === undefined ? undefined : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return res.ok ? res.json() : fail(res);
}

/** POST that answers with server-sent events. */
export async function stream(path: string, body: unknown, onEvent: (e: any) => void) {
  const res = await fetch(`/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) await fail(res);
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  for (let buffer = ''; ;) {
    const { done, value } = await reader.read();
    if (done) return;
    const blocks = (buffer + value).split('\n\n');
    buffer = blocks.pop()!;
    for (const b of blocks) { const data = /^data: (.*)$/m.exec(b); if (data) onEvent(JSON.parse(data[1]!)); }
  }
}

export const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;
export const nice = (s: string) => ({ nonveg: 'Non-veg', veg: 'Vegetarian', eggetarian: 'Eggetarian', jain: 'Jain' })[s] ?? s.replaceAll('_', ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase());
