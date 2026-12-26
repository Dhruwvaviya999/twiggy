'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { rupees, type Entry, type Pending } from './lib';
import { ToolCall } from './ToolCall';
import { speak, stopSpeaking, useListening, type VoiceLang } from './voice';

const Mic = () => <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>;

export function Chat({ entries, pending, suggestions, busy, onSend, onReset }: {
  entries: Entry[]; pending: Pending; suggestions: string[]; busy: boolean; onSend: (text: string, confirmId?: string) => void; onReset: () => void;
}) {
  const [draft, setDraft] = useState('');
  const log = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  useEffect(() => { if (stick.current) log.current?.scrollTo({ top: log.current.scrollHeight }); }, [entries, pending]);

  const [lang, setLang] = useState<VoiceLang>('en-IN');
  /** Read replies aloud. Null until the user decides: using the microphone turns it on, unless they turned it off. */
  const [aloud, setAloud] = useState<boolean | null>(null);
  const [check, setCheck] = useState(false);
  const voice = useListening(lang, (text) => {
    setAloud((a) => a ?? true);
    // A misheard word must not place or change an order: with a preview open, or a half-typed message, the user sends it.
    if (pending || draft.trim() || busy) { setDraft((d) => `${d} ${text}`.trim()); setCheck(true); } else send(text);
  });
  const wasBusy = useRef(false);
  useEffect(() => {
    const last = entries.findLast((e) => e.role === 'assistant'); // an order update may have arrived after it
    if (wasBusy.current && !busy && aloud && last) speak([...last.parts.map((p) => (p.type === 'text' ? p.text : '')), last.error ?? ''].join(' '));
    wasBusy.current = busy;
  }, [busy, entries, aloud]);
  useEffect(() => stopSpeaking, []);

  const send = (text: string, id?: string) => { if (busy || !text.trim()) return; stopSpeaking(); setCheck(false); stick.current = true; onSend(text.trim(), id); setDraft(''); };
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
      {(voice.problem || check) && <p className="hint voice-note" role="status">{voice.problem || 'Check what I heard, then press Send.'}</p>}
      <form className="composer" onSubmit={(e: FormEvent) => { e.preventDefault(); send(draft); }}>
        <input value={voice.listening ? voice.heard : draft} readOnly={voice.listening} onChange={(e) => setDraft(e.target.value)} maxLength={1000} placeholder={voice.listening ? 'Listening...' : pending ? 'Say yes, or change something' : 'Ask for food'} aria-label="Message" autoFocus />
        {voice.supported && <button type="button" className="mic" aria-pressed={voice.listening} aria-label={voice.listening ? 'Stop listening' : 'Speak'} title="Your browser may send the audio to its speech service" disabled={busy} onClick={voice.listening ? voice.stop : voice.start}><Mic /></button>}
        <button className="primary" disabled={busy || voice.listening || !draft.trim()}>Send</button>
      </form>
      <div className="options">
        {voice.supported && <label>Voice<select value={lang} disabled={voice.listening} onChange={(e) => setLang(e.target.value as VoiceLang)}><option value="en-IN">English or Hinglish</option><option value="hi-IN">हिंदी</option></select></label>}
        {voice.supported && <label><input type="checkbox" checked={!!aloud} onChange={(e) => { setAloud(e.target.checked); if (!e.target.checked) stopSpeaking(); }} />Read replies aloud</label>}
        {entries.length > 0 && <button type="button" className="link" disabled={busy} onClick={() => { voice.cancel(); stopSpeaking(); onReset(); }}>New chat</button>}
      </div>
    </section>
  );
}
