'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { api, nice, type Options, type User } from './lib';

/** Used for sign-up (with email and password) and for editing the profile. */
export function ProfileForm({ user, signUp, onDone }: { user?: User; signUp?: boolean; onDone: (u: User) => void }) {
  const [options, setOptions] = useState<Options>();
  const [city, setCity] = useState(user?.city ?? 'Bengaluru');
  const [picked, setPicked] = useState(new Set(user?.allergens));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<Options>('/options').then(setOptions, (e) => setError(e.message)); }, []);
  if (!options) return <p className="muted">{error || 'Loading…'}</p>;

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const text = (k: string) => String(f.get(k) ?? '').trim();
    setBusy(true); setError('');
    try {
      const other = text('other').split(',').map((s) => s.trim()).filter(Boolean);
      const body = {
        name: text('name'), diet: text('diet'), city, area: text('area') || null, addressLine: text('address'),
        allergens: [...picked].filter((a) => options.allergens.includes(a)).concat(other), budget: text('budget') ? Number(text('budget')) : null,
        ...(signUp ? { email: text('email'), password: text('password') } : {}),
      };
      onDone((await api<{ user: User }>(signUp ? '/auth/signup' : '/me', signUp ? 'POST' : 'PUT', body)).user);
    } catch (x) { setError((x as Error).message); } finally { setBusy(false); }
  };
  const toggle = (a: string) => setPicked((s) => { const n = new Set(s); if (!n.delete(a)) n.add(a); return n; });

  return (
    <form className="form" onSubmit={submit}>
      {signUp && <>
        <label>Email<input name="email" type="email" required autoComplete="email" /></label>
        <label>Password<input name="password" type="password" required minLength={8} autoComplete="new-password" placeholder="At least 8 characters" /></label>
      </>}
      <label>Name<input name="name" required maxLength={60} defaultValue={user?.name} autoComplete="given-name" /></label>
      <fieldset>
        <legend>Diet</legend>
        <div className="chips">{options.diets.map((d) => (
          <label key={d} className="chip"><input type="radio" name="diet" value={d} required defaultChecked={(user?.diet ?? 'veg') === d} />{nice(d)}</label>
        ))}</div>
      </fieldset>
      <fieldset>
        <legend>Allergies</legend>
        <div className="chips">{options.allergens.map((a) => (
          <label key={a} className="chip"><input type="checkbox" checked={picked.has(a)} onChange={() => toggle(a)} />{nice(a)}</label>
        ))}</div>
        <input name="other" aria-label="Other allergies" placeholder="Others, separated by commas" defaultValue={user?.untracked_allergens.join(', ')} />
        <p className="hint">Restaurants only declare the seven above. For any other allergy, Genie blocks every dish it cannot confirm.</p>
      </fieldset>
      <div className="row">
        <label>City<select value={city} onChange={(e) => setCity(e.target.value)}>{Object.keys(options.cities).map((c) => <option key={c}>{c}</option>)}</select></label>
        <label>Area<select name="area" key={city} defaultValue={options.cities[city]?.find((a) => user?.address.endsWith(`, ${a}`)) ?? ''}><option value="">City centre</option>{options.cities[city]?.map((a) => <option key={a}>{a}</option>)}</select></label>
      </div>
      <label>Address<input name="address" required minLength={3} maxLength={160} placeholder="Flat, building, street" autoComplete="street-address"
        defaultValue={user && Object.values(options.cities).flat().reduce((a, x) => (a.endsWith(`, ${x}`) ? a.slice(0, -x.length - 2) : a), user.address)} /></label>
      <label>Usual budget per order (₹)<input name="budget" type="number" min={1} max={1000000} defaultValue={user?.budget ?? ''} placeholder="Optional" /></label>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary" disabled={busy}>{busy ? 'Saving…' : signUp ? 'Create account' : 'Save profile'}</button>
    </form>
  );
}
