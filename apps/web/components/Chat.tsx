'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { rupees, type Entry, type Pending } from './lib';
import { ToolCall } from './ToolCall';

export function Chat({ entries, pending, suggestions, busy, onSend, onReset }: {
  entries: Entry[]; pending: Pending; suggestions: string[]; busy: boolean; onSend: (text: string, confirmId?: string) => void; onReset: () => void;
}) {
  const [draft, setDraft] = useState('');
  const log = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => { if (stick.current) log.current?.scrollTo({ top: log.current.scrollHeight }); }, [entries, pending]);

  const send = (text: string, id?: string) => { if (busy || !text.trim()) return; stick.current = true; onSend(text.trim(), id); setDraft(''); };
  return (
    <section className="chat" aria-label="Chat with Genie">
      <div className="log" ref={log} role="log" aria-live="polite" onScroll={(e) => { const t = e.currentTarget; stick.current = t.scrollHeight - t.scrollTop - t.clientHeight < 80; }}>
        {entries.length === 0 && (
          <div className="empty">
            <h2>What do you feel like eating?</h2>
            <div className="suggest">{suggestions.map((s) => <button key={s} onClick={() => send(s)}>{s}</button>)}</div>
          </div>
        )}
        {entries.map((e, i) => (e.role === 'user' ? <p key={i} className="me">{e.text}</p>
          : e.role === 'status' ? <p key={i} className="status">{e.text}</p>
            : <div key={i} className="genie">
              {e.parts.map((p, j) => (p.type === 'text' ? <p key={j} className="say">{p.text.replaceAll('**', '').trim()}</p> : <ToolCall key={p.id} part={p} />))}
              {busy && i === entries.findLastIndex((x) => x.role === 'assistant') && <p className="typing" aria-label="Genie is working"><i /><i /><i /></p>}
              {e.error && <p className="error" role="alert">{e.error}</p>}
            </div>))}
      </div>
      {pending && !busy && (
        <div className="confirm">
          <span>{pending.second ? `Confirm once more: ${rupees(pending.total)}` : `Order total ${rupees(pending.total)}`}</span>
          <button className="primary" onClick={() => send(pending.second ? `Yes, confirm ${rupees(pending.total)}` : 'Yes, place the order', pending.confirmation_id)}>{pending.second ? 'Yes, I am sure' : 'Confirm order'}</button>
        </div>
      )}
      <form className="composer" onSubmit={(e: FormEvent) => { e.preventDefault(); send(draft); }}>
        <input value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={1000} placeholder={pending ? 'Say yes, or change something' : 'Ask for food'} aria-label="Message" autoFocus />
        <button className="primary" disabled={busy || !draft.trim()}>Send</button>
        {entries.length > 0 && <button type="button" className="link" disabled={busy} onClick={onReset}>New chat</button>}
      </form>
    </section>
  );
}
