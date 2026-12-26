'use client';
import { useState } from 'react';
import { api, nice, rupees, type Cart, type Order } from './lib';

export function CartPanel({ cart, orders, busy, onCart, onError }: { cart: Cart | null; orders: Order[]; busy: boolean; onCart: (c: Cart) => void; onError: (m: string) => void }) {
  const [saving, setSaving] = useState(false);
  const act = async (fn: () => Promise<void>) => { setSaving(true); try { await fn(); } catch (e) { onError((e as Error).message); } finally { setSaving(false); } };
  const set = (id: string, quantity: number) => act(async () => onCart(await api<Cart>(`/cart/items/${id}`, 'PUT', { quantity })));
  return (
    <aside className="side" aria-label="Cart and orders">
      <section className="card">
        <h2>Cart {cart?.restaurant && <small>{cart.restaurant.name}</small>}</h2>
        {!cart?.items.length ? <p className="muted">Empty. Tell Genie what you want.</p> : <>
          <ul className="items">{cart.items.map((i) => (
            <li key={i.dish_id}>
              <span className={`dot ${i.veg_type}`} role="img" aria-label={nice(i.veg_type)} />
              <span className="name">{i.name}<small>{rupees(i.unit_price)} each</small></span>
              <span className="stepper">
                <button aria-label={`One less ${i.name}`} disabled={busy || saving} onClick={() => set(i.dish_id, i.quantity - 1)}>−</button>
                <output>{i.quantity}</output>
                <button aria-label={`One more ${i.name}`} disabled={busy || saving || i.quantity >= 50} onClick={() => set(i.dish_id, i.quantity + 1)}>+</button>
              </span>
              <span className="price">{rupees(i.line_total)}</span>
            </li>
          ))}</ul>
          <p className="total"><span>Total</span><strong>{rupees(cart.total)}</strong></p>
          {cart.notes.length === 0 && <p className="hint">Arrives in about {cart.eta_minutes} min. No extra fees.</p>}
          {cart.over_budget && <p className="warn">{rupees(cart.over_budget_by)} over {cart.budget_source === 'stated' ? 'the limit you gave' : 'your usual budget'} of {rupees(cart.budget!)}.</p>}
          {cart.problems.map((p) => <p key={p} className="error">{p}</p>)}
          {cart.notes.map((n) => <p key={n} className="hint">{n}</p>)}
        </>}
      </section>
      {orders.length > 0 && <section className="card">
        <h2>Orders</h2>
        {orders.map((o) => (
          <article key={o.order_id} className="order">
            <p><strong>{o.restaurant.name}</strong><span>{rupees(o.total)}</span></p>
            <p className="hint">{o.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}</p>
            {o.status === 'CANCELLED' ? <p className="warn">Cancelled</p> : <>
              <div className="track" aria-hidden>{o.timeline.map((t) => <i key={t.status} className={t.reached ? 'on' : ''} />)}</div>
              <p className="hint">{nice(o.status)}{o.can_cancel && <button className="link" disabled={saving} onClick={() => act(async () => { await api(`/orders/${o.order_id}/cancel`, 'POST', {}); })}>Cancel order</button>}</p>
            </>}
          </article>
        ))}
      </section>}
    </aside>
  );
}
