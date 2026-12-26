'use client';
import { useState, type FormEvent } from 'react';
import { api, type User } from './lib';
import { ProfileForm } from './ProfileForm';

export function Auth({ onUser }: { onUser: (u: User) => void }) {
  const [mode, setMode] = useState<'login' | 'signup'>('signup');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const logIn = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true); setError('');
    try { onUser((await api<{ user: User }>('/auth/login', 'POST', { email: f.get('email'), password: f.get('password') })).user); }
    catch (x) { setError((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <main className="auth">
      <div className="pitch">
        <h1>Twiggy Genie</h1>
        <p>Say what you feel like eating. Genie finds it, keeps it safe for your diet and allergies, and orders only after you say yes.</p>
        <p className="quote">“Something spicy under ₹300, in 30 minutes, no peanuts.”</p>
      </div>
      <div className="card">
        <div className="tabs">
          <button aria-pressed={mode === 'signup'} onClick={() => setMode('signup')}>Sign up</button>
          <button aria-pressed={mode === 'login'} onClick={() => setMode('login')}>Log in</button>
        </div>
        {mode === 'signup' ? <ProfileForm signUp onDone={onUser} /> : (
          <form className="form" onSubmit={logIn}>
            <label>Email<input name="email" type="email" required autoComplete="email" /></label>
            <label>Password<input name="password" type="password" required autoComplete="current-password" /></label>
            {error && <p className="error" role="alert">{error}</p>}
            <button className="primary" disabled={busy}>{busy ? 'Logging in…' : 'Log in'}</button>
          </form>
        )}
      </div>
    </main>
  );
}
