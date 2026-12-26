import { describe, expect, it } from 'vitest';
import { classifyConsent } from '../src/genie/consent.ts';
import { afterTool, beforeTool, beginTurn, newGate } from '../src/genie/gate.ts';

describe('consent', () => {
  it.each(['yes', 'Yes!', 'yes please', 'ok', 'Okay, go ahead', 'sure, place the order', 'confirm', 'yes confirm it', 'haan', 'haan ji', 'haan kar do', 'theek hai', 'ha bhai order kar do', 'go ahead', '👍', '👍🏽', 'yes, 686', 'yes ₹686 is fine', 'हाँ', 'done'])(
    '%j is a yes', (t) => expect(classifyConsent(t, 686)).toBe('yes'));
  it.each(['no', 'nahi', 'nahi yaar', 'mat karo', 'cancel it', "don't place it", 'yes, do not order', 'wait', 'haan nahi', 'ruko', 'not yet'])(
    '%j is a no', (t) => expect(classifyConsent(t, 686)).toBe('no'));
  it.each(['yes but make it two', 'yes, and add a lassi', 'yes?', 'is it spicy?', 'ok what about dessert', 'make it two', 'yes 999', 'yes if it arrives by 8', 'two', '', 'please', 'the order', 'haan lekin do kar do plates', 'yes remove the dosa'])(
    '%j is neither', (t) => expect(classifyConsent(t, 686)).toBe('other'));
});

const preview = (total = 686) => ({ confirmation_id: 'cnf_1', total, requires_extra_confirmation: total > 2000 });
const place = (g: ReturnType<typeof newGate>, t: ReturnType<typeof beginTurn>) => beforeTool(g, t, 'place_order', { confirmation_id: 'whatever the model says' });
const say = (g: ReturnType<typeof newGate>, text: string, last = '') => beginTurn(g, { text }, last);

describe('order gate', () => {
  it('rejects place_order in the same turn as the preview, even if that message was a yes', () => {
    const g = newGate(); const t = say(g, 'yes order it');
    expect(place(g, t)).toMatchObject({ reject: expect.stringMatching(/^NO_PREVIEW/) });
    afterTool(g, 'preview_order', preview());
    expect(place(g, t)).toMatchObject({ reject: expect.stringMatching(/^NEEDS_USER_YES/) });
  });
  it('allows it after an explicit yes, and uses the id the user saw', () => {
    const g = newGate(); say(g, 'dosa please'); afterTool(g, 'preview_order', preview());
    expect(place(g, say(g, 'haan'))).toEqual({ args: { confirmation_id: 'cnf_1' } });
  });
  it('"yes but make it two" is a change', () => {
    const g = newGate(); say(g, 'dosa'); afterTool(g, 'preview_order', preview());
    expect(place(g, say(g, 'yes but make it two'))).toMatchObject({ reject: expect.stringMatching(/^NEEDS_USER_YES/) });
  });
  it('a no, or any cart change, drops the preview', () => {
    const g = newGate(); say(g, 'dosa'); afterTool(g, 'preview_order', preview()); say(g, 'no');
    expect(place(g, say(g, 'yes'))).toMatchObject({ reject: expect.stringMatching(/^NO_PREVIEW/) });
    afterTool(g, 'preview_order', preview()); const t = say(g, 'yes'); afterTool(g, 'update_cart_item', {});
    expect(place(g, t)).toMatchObject({ reject: expect.stringMatching(/^NO_PREVIEW/) });
  });
  it('above ₹2,000 takes two separate yes messages', () => {
    const g = newGate(); say(g, 'ten biryanis'); afterTool(g, 'preview_order', preview(3410));
    const first = say(g, 'yes');
    expect(place(g, first)).toMatchObject({ reject: expect.stringMatching(/^SECOND_CONFIRMATION/) });
    expect(place(g, first)).toMatchObject({ reject: expect.stringMatching(/^SECOND_CONFIRMATION/) }); // retrying does not count
    expect(place(g, say(g, 'yes'))).toEqual({ args: { confirmation_id: 'cnf_1', confirmed_total: 3410 } });
  });
  it('the two yeses must be consecutive', () => {
    const g = newGate(); say(g, 'x'); afterTool(g, 'preview_order', preview(3410)); say(g, 'yes'); say(g, 'is it spicy?');
    expect(place(g, say(g, 'yes'))).toMatchObject({ reject: expect.stringMatching(/^SECOND_CONFIRMATION/) });
  });
  it('the Confirm button counts only for the preview on screen', () => {
    const g = newGate(); say(g, 'dosa'); afterTool(g, 'preview_order', preview());
    expect(place(g, beginTurn(g, { text: 'Confirm order', confirmId: 'cnf_old' }, ''))).toHaveProperty('reject');
    expect(place(g, beginTurn(g, { text: 'Confirm order', confirmId: 'cnf_1' }, ''))).toHaveProperty('args');
  });
  it('cancels only when asked', () => {
    const g = newGate();
    expect(beforeTool(g, say(g, 'where is my food'), 'cancel_order', {})).toHaveProperty('reject');
    expect(beforeTool(g, say(g, 'cancel my order'), 'cancel_order', {})).toHaveProperty('args');
  });
});

describe('limits from the user\'s words', () => {
  it('adds budget and allergens the model forgot', () => {
    const g = newGate(); const t = say(g, 'spicy under 300, no peanuts, I am vegetarian');
    expect(beforeTool(g, t, 'add_to_cart', { dish_id: 'D1' })).toEqual({ args: { dish_id: 'D1', budget: 300, avoid_allergens: ['peanut'], diet: 'veg' } });
    expect(beforeTool(g, say(g, 'the first one'), 'preview_order', {})).toMatchObject({ args: { budget: 300 } });
  });
  it('the model cannot raise the budget alone', () => {
    const g = newGate(); const t = say(g, 'dessert under 150');
    expect(beforeTool(g, t, 'preview_order', { budget: 400 })).toHaveProperty('reject');
    expect(beforeTool(g, say(g, 'yes', 'The cheapest is ₹184. Is that okay?'), 'preview_order', { budget: 184 })).toMatchObject({ args: { budget: 184 } });
    expect(beforeTool(g, say(g, 'ok up to 250'), 'preview_order', {})).toMatchObject({ args: { budget: 250 } });
  });
  it('drops a budget the user never mentioned', () => {
    const g = newGate();
    expect(beforeTool(g, say(g, 'one dosa'), 'add_to_cart', { dish_id: 'D1', budget: 100 })).toEqual({ args: { dish_id: 'D1' } });
  });
});
