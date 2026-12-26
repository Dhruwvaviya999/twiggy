import { useEffect, useRef, useState } from 'react';

/** The parts of the Web Speech API used here. TypeScript has no types for recognition, and Chrome and Safari still prefix it. */
type Recognition = {
  lang: string; interimResults: boolean; start(): void; stop(): void; abort(): void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null;
};
const recognizer = () => {
  const w = window as unknown as Record<string, (new () => Recognition) | undefined>;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

const PROBLEMS: Record<string, string> = {
  'not-allowed': 'The microphone is blocked. Allow it in the browser, or type instead.',
  'service-not-allowed': 'This browser does not allow voice here. Type instead.',
  'audio-capture': 'No microphone was found.',
  'no-speech': 'I did not hear anything. Try again.',
  network: 'Voice needs an internet connection. Type instead.',
};

export type VoiceLang = 'en-IN' | 'hi-IN';

/** Speech to text. `onDone` gets the whole sentence once the user stops talking. */
export function useListening(lang: VoiceLang, onDone: (text: string) => void) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState('');
  const [problem, setProblem] = useState('');
  const current = useRef<Recognition | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  // Checked after the page loads, because the static page is built without a browser.
  useEffect(() => { setSupported(!!recognizer()); return () => current.current?.abort(); }, []);

  const start = () => {
    const Recognizer = recognizer();
    if (!Recognizer || current.current) return;
    window.speechSynthesis?.cancel(); // otherwise the microphone hears Genie
    const r = new Recognizer();
    let text = '';
    r.lang = lang;
    r.interimResults = true;
    r.onresult = (e) => { text = Array.from(e.results, (x) => x[0]!.transcript).join(' ').replace(/\s+/g, ' ').trim(); setHeard(text); };
    r.onerror = (e) => { text = ''; if (e.error !== 'aborted') setProblem(PROBLEMS[e.error] ?? 'Voice did not work. Type instead.'); };
    r.onend = () => { current.current = null; setListening(false); setHeard(''); if (text) done.current(text); };
    setProblem(''); setHeard('');
    try { r.start(); current.current = r; setListening(true); } catch { setProblem('Voice did not start. Try again.'); }
  };
  return { supported, listening, heard, problem, start, stop: () => current.current?.stop(), cancel: () => current.current?.abort() };
}

const HINDI = /[\u0900-\u097F]|\b(hai|hain|aap|aapka|aapke|kya|karoon|karein|nahi|kuch|mein|liye)\b/i;

/** Reads a reply aloud. "₹1,544" is said as rupees. */
export function speak(text: string) {
  const synth = window.speechSynthesis;
  if (!synth || !text.trim()) return;
  synth.cancel();
  const lang = HINDI.test(text) ? 'hi-IN' : 'en-IN';
  const u = new SpeechSynthesisUtterance(text.replaceAll('**', '').replace(/₹\s?([\d,]+)/g, (_, n: string) => `${n.replaceAll(',', '')} ${lang === 'hi-IN' ? 'रुपये' : 'rupees'}`).replace(/\bETA\b/g, 'arrival time'));
  u.lang = lang;
  const voice = synth.getVoices().find((v) => v.lang.replace('_', '-') === lang);
  if (voice) u.voice = voice;
  synth.speak(u);
}
export const stopSpeaking = () => window.speechSynthesis?.cancel();
