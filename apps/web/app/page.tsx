'use client';
import { useCallback, useEffect, useState } from 'react';
import { Auth } from '../components/Auth';
import { CartPanel } from '../components/CartPanel';
import { Chat } from '../components/Chat';
import { Connect } from '../components/Connect';
import { api, ApiError, nice, stream, type Cart, type Entry, type Order, type Part, type Pending, type User } from '../components/lib';
import { ProfileForm } from '../components/ProfileForm';

const CHANGES_CART = new Set(['add_to_cart', 'update_cart_item', 'remove_from_cart', 'place_order']);
const NEWS: Record<string, string> = {
  ACCEPTED: 'accepted your order', PREPARING: 'is preparing your food', OUT_FOR_DELIVERY: 'has sent your order out', DELIVERED: 'has delivered your order. Enjoy!', CANCELLED: 'order was cancelled',
};

export default function Home() {
  const [user, setUser] = useState<User | null>();
  const [error, setError] = useState('');
  useEffect(() => { api<{ user: User }>('/me').then((r) => setUser(r.user), (e) => { if (e instanceof ApiError && e.code === 'UNAUTHENTICATED') setUser(null); else setError(e.message); }); }, []);
  if (error) return <main className="page"><p className="error" role="alert">{error}</p></main>;
  if (user === undefined) return <main className="page"><p className="muted">Loading…</p></main>;
  return user ? <App user={user} onUser={setUser} /> : <Auth onUser={setUser} />;
}

function App({ user, onUser }: { user: User; onUser: (u: User | null) => void }) {
  const [view, setView] = useState<'chat' | 'profile' | 'connect'>('chat');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [pending, setPending] = useState<Pending>(null);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [cart, setCart] = useState<Cart | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  const loadCart = useCallback(() => api<Cart>('/cart').then(setCart, () => {}), []);
  const loadChat = useCallback(() => api<{ transcript: Entry[]; pending: Pending; suggestions: string[]; model: string | null }>('/genie/chat').then((c) => {
    setEntries(c.transcript); setPending(c.pending); setSuggestions(c.suggestions);
    if (!c.model) setNotice('Genie is offline: this server has no LLM key. The MCP server still works.');
  }, (e) => setNotice(e.message)), []);
  useEffect(() => { loadChat(); loadCart(); }, [loadChat, loadCart]);

  // Order updates are pushed by the server and appear in the chat.
  useEffect(() => {
    const seen = new Map<string, string>();
    let first = true;
    const source = new EventSource('/api/orders/stream');
    source.addEventListener('orders', (e) => {
      const list = JSON.parse((e as MessageEvent).data) as Order[];
      const news = list.filter((o) => !first && seen.has(o.order_id) && seen.get(o.order_id) !== o.status && NEWS[o.status]);
      for (const o of list) seen.set(o.order_id, o.status);
      first = false;
      setOrders(list);
      if (news.length) setEntries((x) => [...x, ...news.map((o) => ({ role: 'status' as const, text: `${o.restaurant.name} ${NEWS[o.status]}` }))]);
    });
    return () => source.close();
  }, []);

  /** Edits the newest assistant entry while its reply streams in. */
  const patch = (fn: (parts: Part[]) => Part[], err?: string) => setEntries((x) => {
    const i = x.findLastIndex((e) => e.role === 'assistant');
    return x.map((e, j) => (j === i && e.role === 'assistant' ? { ...e, parts: fn(e.parts), error: err ?? e.error } : e));
  });

  const send = async (text: string, confirmId?: string) => {
    const before = pending;
    setBusy(true); setNotice(''); setPending(null);
    setEntries((x) => [...x, { role: 'user', text }, { role: 'assistant', parts: [] }]);
    try {
      await stream('/genie/chat', { text, confirm_id: confirmId }, (e) => {
        if (e.type === 'text') patch((ps) => { const last = ps.at(-1); return last?.type === 'text' ? [...ps.slice(0, -1), { type: 'text', text: last.text + e.delta }] : [...ps, { type: 'text', text: e.delta }]; });
        if (e.type === 'tool_start') patch((ps) => [...ps, { type: 'tool', id: e.id, name: e.name, args: e.args }]);
        if (e.type === 'tool_end') { patch((ps) => ps.map((p) => (p.type === 'tool' && p.id === e.id ? { ...p, ok: e.ok, ms: e.ms, result: e.result } : p))); if (CHANGES_CART.has(e.name)) loadCart(); }
        if (e.type === 'error') patch((ps) => ps, e.message);
        if (e.type === 'state') setPending(e.pending);
      });
    } catch (e) {
      patch((ps) => ps, (e as Error).message);
      // The preview may still be open on the server. Keep it on screen, so that speech still waits for Send, then ask the server.
      setPending(before);
      api<{ pending: Pending }>('/genie/chat').then((c) => setPending(c.pending), () => {});
    } finally { setBusy(false); }
  };

  return (
    <div className="shell">
      <header>
        <h1>Twiggy Genie</h1>
        <nav aria-label="Main">
          {(['chat', 'profile', 'connect'] as const).map((v) => <button key={v} aria-current={view === v ? 'page' : undefined} onClick={() => setView(v)}>{nice(v)}</button>)}
          <button onClick={() => api('/auth/logout', 'POST', {}).finally(() => onUser(null))}>Log out</button>
        </nav>
        <p className="rules">{nice(user.diet)}{user.allergens.length > 0 && <>, no {user.allergens.map((a) => a.replaceAll('_', ' ')).join(', ')}</>}, {user.city}</p>
      </header>
      {notice && <p className="notice" role="status">{notice}</p>}
      {view === 'connect' ? <Connect /> : view === 'profile'
        ? <main className="page"><h2>Profile</h2><p className="hint">Genie and every connected assistant follow these rules on every order.</p><div className="card"><ProfileForm user={user} onDone={(u) => { onUser(u); setView('chat'); loadCart(); }} /></div></main>
        : <main className="main">
          <Chat entries={entries} pending={pending} suggestions={suggestions} busy={busy} onSend={send} onReset={() => api('/genie/reset', 'POST', {}).then(loadChat, (e) => setNotice(e.message))} />
          <CartPanel cart={cart} orders={orders} busy={busy} onError={setNotice} onCart={(c) => { setCart(c); setPending(null); }} />
        </main>}
    </div>
  );
}
