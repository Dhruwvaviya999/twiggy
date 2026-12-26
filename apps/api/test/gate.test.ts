import { describe, expect, it } from 'vitest';
import { classifyConsent } from '../src/genie/consent.ts';
import { replyLanguage } from '../src/genie/prompt.ts';
import { afterTool, beforeTool, beginTurn, newGate } from '../src/genie/gate.ts';

describe('consent', () => {
  it.each(['yes', 'Yes!', 'yes please', 'ok', 'Okay, go ahead', 'sure, place the order', 'confirm', 'yes confirm it', 'haan', 'haan ji', 'haan kar do', 'theek hai', 'ha bhai order kar do', 'go ahead', '👍', '👍🏽', 'yes, 686', 'yes ₹686 is fine', 'हाँ', 'done', 'yes 686 is the total amount', 'I confirm the amount of ₹686', 'haan bhej do', 'हाँ ऑर्डर कर दो', 'do it', 'yes please do', 'yes that is fine', 'all good, go ahead', 'yes thanks', 'ok go ahead, thanks', 'yes that is right', 'haan haan',
    'ऑर्डर कर दो', 'कर दो', 'हाँ।', 'ठीक है।'])(
    '%j is a yes', (t) => expect(classifyConsent(t, 686)).toBe('yes'));
  it.each(['no', 'nahi', 'nahi yaar', 'mat karo', 'cancel it', "don't place it", 'yes, do not order', 'wait', 'haan nahi', 'ruko', 'not yet', 'नही'])(
    '%j is a no', (t) => expect(classifyConsent(t, 686)).toBe('no'));
  it.each(['yes but make it two', 'yes, and add a lassi', 'yes?', 'is it spicy?', 'ok what about dessert', 'make it two', 'yes 999', 'yes if it arrives by 8', 'two', '', 'please', 'the order', 'haan lekin do kar do plates', 'yes remove the dosa',
    'haan do kar do', 'हाँ दो कर दो', 'do kar do', 'haan do', 'do order kar do', 'ab do kar do bhai', 'is that amount correct', 'is my order confirmed', 'is it ok', 'do i confirm now',
    // An independent review: questions without a question mark, laughter, and a polite "never mind"
    'ok is it 686', 'okay is that the total 686', 'yeah right', '686 right', 'ha ha good', 'haha ok', 'ok thanks', 'sure, thanks', 'k thanks bhai',
    'please confirm the amount', 'confirm the total amount for me please', 'i am done', 'done for now', 'ok that is all for now thanks'])(
    '%j is neither', (t) => expect(classifyConsent(t, 686)).toBe('other'));
});

const preview = (total = 686) => ({ confirmation_id: 'cnf_1', total, requires_extra_confirmation: total > 2000 });
const place = (g: ReturnType<typeof newGate>, t: ReturnType<typeof beginTurn>) => beforeTool(g, t, 'place_order', { confirmation_id: 'whatever the model says' });
const say = (g: ReturnType<typeof newGate>, text: string, last = g.pending ? `The total is ₹${g.pending.total}. Shall I place the order?` : '') => beginTurn(g, { text }, last);

describe('order gate', () => {
  it('rejects place_order in the same turn as the preview, even if that message was a yes', () => {
    const g = newGate(); const t = say(g, 'yes order it');
    expect(place(g, t)).toMatchObject({ reject: expect.stringMatching(/^NO_PREVIEW/) });
    afterTool(g, 'preview_order', true, preview());
    expect(place(g, t)).toMatchObject({ reject: expect.stringMatching(/^NEEDS_USER_YES/) });
  });
  it('allows it after an explicit yes, and uses the id the user saw', () => {
    const g = newGate(); say(g, 'dosa please'); afterTool(g, 'preview_order', true, preview());
    expect(place(g, say(g, 'haan'))).toEqual({ args: { confirmation_id: 'cnf_1' } });
  });
  it('"yes but make it two" is a change', () => {
    const g = newGate(); say(g, 'dosa'); afterTool(g, 'preview_order', true, preview());
    expect(place(g, say(g, 'yes but make it two'))).toMatchObject({ reject: expect.stringMatching(/^NEEDS_USER_YES/) });
  });
  it('a no, or any cart change, drops the preview', () => {
    const g = newGate(); say(g, 'dosa'); afterTool(g, 'preview_order', true, preview()); say(g, 'no');
    expect(place(g, say(g, 'yes'))).toMatchObject({ reject: expect.stringMatching(/^NO_PREVIEW/) });
    afterTool(g, 'preview_order', true, preview()); const t = say(g, 'yes'); afterTool(g, 'update_cart_item', true, {});
    expect(place(g, t)).toMatchObject({ reject: expect.stringMatching(/^NO_PREVIEW/) });
  });
  it('above ₹2,000 takes two separate yes messages', () => {
    const g = newGate(); say(g, 'ten biryanis'); afterTool(g, 'preview_order', true, preview(3410));
    const first = say(g, 'yes');
    expect(place(g, first)).toMatchObject({ reject: expect.stringMatching(/^SECOND_CONFIRMATION/) });
    expect(place(g, first)).toMatchObject({ reject: expect.stringMatching(/^SECOND_CONFIRMATION/) }); // retrying does not count
    expect(place(g, say(g, 'yes'))).toEqual({ args: { confirmation_id: 'cnf_1', confirmed_total: 3410 } });
  });
  it('a yes to another question is not a yes to the order', () => {
    const g = newGate(); say(g, 'dosa'); afterTool(g, 'preview_order', true, preview());
    expect(place(g, say(g, 'yes', 'Added! Want to hear about desserts too?'))).toMatchObject({ reject: expect.stringMatching(/^TOTAL_NOT_SHOWN/) });
    expect(place(g, say(g, 'yes', 'It comes to Rs 686. Shall I order?'))).toHaveProperty('args');
    const h = newGate(); say(h, 'x'); afterTool(h, 'preview_order', true, preview(3410)); say(h, 'yes');
    expect(place(h, say(h, 'yes', '[This reply was cut off by an error.]'))).toHaveProperty('reject');
  });
  it.each(['Your total is ₹686. Would you like to hear about desserts too?', 'Total ₹686. Would you like to order a lassi?', '₹686 total. Shall I add a drink?', 'कुल ₹686। क्या मीठा भी चाहिए?', 'Reply yes to confirm ₹686. Or do you want something else?'])(
    'a yes after %j does not order, although the total is there', (last) => {
      const g = newGate(); say(g, 'dosa'); afterTool(g, 'preview_order', true, preview());
      expect(place(g, say(g, 'yes', last))).toMatchObject({ reject: expect.stringMatching(/^TOTAL_NOT_SHOWN/) });
    });
  it.each(['Total: ₹686. Would you like to confirm this order?', 'Total ₹686. Shall I go ahead and place this order for you?', '₹686. Confirm karein?', 'Kya main ₹686 ka order place kar doon?', 'It is ₹686. Is that amount acceptable to you?',
    'कुल ₹686। क्या मैं अभी ऑर्डर कर दूँ?', 'Total: ₹686. Reply yes to confirm.', 'Total ₹686. Could you please confirm once more?', '₹686 total. Theek hai?', 'Is ₹686 ok?'])(
    'a yes after %j does', (last) => {
      const g = newGate(); say(g, 'dosa'); afterTool(g, 'preview_order', true, preview());
      expect(place(g, say(g, 'yes', last))).toHaveProperty('args');
    });
  it.each(['I am allergic to peanuts by the way', 'I am vegetarian', 'keep it under 300'])('"%s" after the preview needs a new preview', (text) => {
    const g = newGate(); say(g, 'bhel puri'); afterTool(g, 'preview_order', true, preview()); say(g, text);
    expect(place(g, say(g, 'yes', 'Noted! ₹686 in total. Shall I place it?'))).toMatchObject({ reject: expect.stringMatching(/^NO_PREVIEW/) });
  });
  it('the two yeses must be consecutive', () => {
    const g = newGate(); say(g, 'x'); afterTool(g, 'preview_order', true, preview(3410)); say(g, 'yes'); say(g, 'is it spicy?');
    expect(place(g, say(g, 'yes'))).toMatchObject({ reject: expect.stringMatching(/^SECOND_CONFIRMATION/) });
  });
  it('the Confirm button counts only for the preview on screen', () => {
    const g = newGate(); say(g, 'dosa'); afterTool(g, 'preview_order', true, preview());
    expect(place(g, beginTurn(g, { text: 'Confirm order', confirmId: 'cnf_old' }, ''))).toHaveProperty('reject');
    expect(place(g, beginTurn(g, { text: 'Confirm order', confirmId: 'cnf_1' }, ''))).toHaveProperty('args');
  });
  it('cancels only when asked', () => {
    const g = newGate();
    expect(beforeTool(g, say(g, 'where is my food'), 'cancel_order', {})).toHaveProperty('reject');
    expect(beforeTool(g, say(g, 'cancel my order'), 'cancel_order', {})).toHaveProperty('args');
    expect(beforeTool(g, say(g, 'order cancel kar do'), 'cancel_order', {})).toHaveProperty('args');
    expect(beforeTool(g, say(g, 'yes', 'Do you want me to cancel it?'), 'cancel_order', {})).toHaveProperty('args');
    expect(beforeTool(g, say(g, 'yes', 'You can still cancel. Want a tip on reheating?'), 'cancel_order', {})).toHaveProperty('reject');
    for (const t of ["don't cancel my order", 'cancel mat karna', 'what is your cancellation policy']) expect(beforeTool(g, say(g, t), 'cancel_order', {}), t).toHaveProperty('reject');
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
  it('a yes covers the amount shown, never a rounded-up one', () => {
    const g = newGate(); say(g, 'dosa under 300');
    expect(beforeTool(g, say(g, 'haan', 'Two dosas cost ₹544, over your ₹300 limit. Go ahead?'), 'preview_order', { budget: 600 })).toMatchObject({ args: { budget: 544 } });
    const h = newGate(); say(h, 'dosa under 300');
    expect(beforeTool(h, say(h, 'haan', 'Shall I look for something else?'), 'preview_order', { budget: 600 })).toHaveProperty('reject');
  });
  it('a yes covers what the cart costs, not other amounts in the same message', () => {
    const g = newGate(); say(g, 'dosa under 300');
    expect(beforeTool(g, say(g, 'yes', 'One is ₹343. A party pack would be ₹1,900. Is ₹343 ok?'), 'preview_order', { budget: 1900 })).toMatchObject({ args: { budget: 343 } });
    const h = newGate(); say(h, 'dosa under 300'); afterTool(h, 'preview_order', false, 'OVER_STATED_BUDGET: The total is ₹686, which is ₹386 over the ₹300 limit the user gave for this order.');
    expect(beforeTool(h, say(h, 'yes', 'Each is ₹343, so two are Rs 686. Is that ok?'), 'preview_order', { budget: 700 })).toMatchObject({ args: { budget: 686 } });
  });
  it.each([['no, 686 is too much', 686], ['544 zyada hai', 544], ['deliver to flat 900', 900], ['why is 343 ok', 343], ['is 343 ok', 343]])('"%s" does not raise the budget', (text, budget) => {
    const g = newGate(); say(g, 'dosa under 300');
    expect(beforeTool(g, say(g, text, `The total is ₹${budget}. Is that ok?`), 'preview_order', { budget })).toHaveProperty('reject');
  });
  it('an amount the user accepts by name does', () => {
    const g = newGate(); say(g, 'dosa under 300');
    expect(beforeTool(g, say(g, '544 is fine', 'Two are ₹544. Is that ok?'), 'preview_order', { budget: 544 })).toMatchObject({ args: { budget: 544 } });
  });
  it('trusts the model for a budget the code could not read, and then holds it', () => {
    const g = newGate(); say(g, 'I have a 300 note, what can I get');
    expect(beforeTool(g, say(g, 'the first one'), 'add_to_cart', { dish_id: 'D1', budget: 300 })).toMatchObject({ args: { budget: 300 } });
    expect(beforeTool(g, say(g, 'add one more'), 'preview_order', { budget: 900 })).toHaveProperty('reject');
  });
  it('keeps an allergy for the next order, but not the budget', () => {
    const g = newGate(); say(g, 'dosa under 300, I am allergic to peanuts'); afterTool(g, 'preview_order', true, preview(272)); say(g, 'yes'); afterTool(g, 'place_order', true, {});
    for (const tool of ['add_to_cart', 'get_menu', 'search_restaurants']) expect(beforeTool(g, say(g, 'now some chaat'), tool, {})).toEqual({ args: { avoid_allergens: ['peanut'] } });
  });
  it('drops a budget the user never mentioned', () => {
    const g = newGate();
    expect(beforeTool(g, say(g, 'one dosa'), 'add_to_cart', { dish_id: 'D1', budget: 100 })).toEqual({ args: { dish_id: 'D1' } });
  });
});

describe('reply language', () => {
  it.each([[['order something spicy under 300'], 'English'], [['kuch spicy khana hai'], 'Hinglish'], [['yes', 'kuch spicy khana hai'], 'Hinglish'], [['yes', 'a dessert under 150'], 'English'], [['कुछ मीठा'], 'Hindi'], [['ok'], 'English']])(
    '%j gets %s', (messages, want) => expect(replyLanguage(messages)).toBe(want));
});
