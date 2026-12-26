'use client';
import { rupees, type Preview, type ToolPart } from './lib';

const LABELS: Record<string, [string, string]> = {
  search_restaurants: ['Searching restaurants', 'Searched restaurants'], get_menu: ['Reading the menu', 'Read the menu'], add_to_cart: ['Adding to cart', 'Added to cart'],
  update_cart_item: ['Changing the quantity', 'Changed the quantity'], remove_from_cart: ['Removing from cart', 'Removed from cart'], view_cart: ['Checking the cart', 'Checked the cart'],
  preview_order: ['Preparing the preview', 'Prepared the preview'], place_order: ['Placing the order', 'Placed the order'], track_order: ['Checking the order', 'Checked the order'],
  cancel_order: ['Cancelling the order', 'Cancelled the order'], get_usual_orders: ['Looking up your usual', 'Looked up your usual'],
};

function summary(p: ToolPart): string {
  if (p.ok === undefined) return '';
  if (!p.ok) return String(p.result).split(' What to do next:')[0]!.replace(/^[A-Z_]+: /, '');
  const r = p.result as any;
  if (p.name === 'search_restaurants') return r.match === 'none' || !r.matching_dishes ? 'no match' : `${r.matching_dishes} safe dishes${r.match === 'exact' ? '' : `, ${r.match}`}`;
  if (p.name === 'get_menu') return `${r.restaurant.name}, ${r.dishes.length} safe dishes`;
  if (r?.items && r.total !== undefined) return r.items.length ? `${r.items.map((i: any) => `${i.quantity} × ${i.name}`).join(', ')}, ${rupees(r.total)}` : 'cart is empty';
  return '';
}

export function ToolCall({ part }: { part: ToolPart }) {
  const [doing, done] = LABELS[part.name] ?? [part.name, part.name];
  const state = part.ok === undefined ? 'run' : part.ok ? 'ok' : 'no';
  return (
    <>
      <details className={`tool ${state}`}>
        <summary>
          <b>{state === 'run' ? `${doing}…` : state === 'ok' ? done : `${doing}: stopped`}</b>
          <span>{summary(part)}</span>
          {part.ms !== undefined && <time>{part.ms} ms</time>}
        </summary>
        <p className="hint">{part.name}</p>
        <pre>{JSON.stringify(part.args, null, 2)}</pre>
        {part.result !== undefined && <pre>{typeof part.result === 'string' ? part.result : JSON.stringify(part.result, null, 2)}</pre>}
      </details>
      {part.name === 'preview_order' && part.ok && <PreviewCard p={part.result as Preview} />}
    </>
  );
}

function PreviewCard({ p }: { p: Preview }) {
  return (
    <section className="preview" aria-label="Order preview">
      <h3>{p.restaurant?.name}</h3>
      <ul>{p.items.map((i) => <li key={i.dish_id}><span>{i.quantity} × {i.name}</span><span>{rupees(i.line_total)}</span></li>)}</ul>
      <p className="total"><span>Total</span><strong>{rupees(p.total)}</strong></p>
      <p className="hint">About {p.eta_minutes} min to {p.delivery_address}</p>
      {p.over_budget && <p className="warn">{rupees(p.over_budget_by)} over your budget of {rupees(p.budget!)}.</p>}
      {p.requires_extra_confirmation && <p className="warn">Above ₹2,000, so Genie will ask you to confirm twice.</p>}
    </section>
  );
}
