import type { Diet } from '../domain/diet.ts';
import { stricterDiet } from '../domain/diet.ts';
import { acceptedAmount, amountsIn, hintsAtMoney, statedAllergens, statedBudget, statedDiet } from '../domain/request-text.ts';
import { classifyConsent, type Consent } from './consent.ts';

/** Per-chat state kept in the database. The model can neither see nor change it. */
export type Gate = {
  turn: number;
  /** The preview the user has on screen, and how many separate messages said yes to it. */
  pending: { id: string; total: number; requiresExtra: boolean; turn: number; yeses: number } | null;
  /** Limits read from the user's own words by code, so they hold even if the model forgets to pass them. */
  budget: number | null; avoid: string[]; diet: Diet | null;
  /** The cart total the server last refused as over budget. */
  overTotal?: number | null;
  /** The user said something about money that `statedBudget` may have missed. */
  moneyHint?: boolean;
};
export const newGate = (): Gate => ({ turn: 0, pending: null, budget: null, avoid: [], diet: null, overTotal: null, moneyHint: false });

/** `consent` is what the message says. `orderYes` is whether it said yes to the order, not to some other question. */
export type Turn = { text: string; lastAssistantText: string; consent: Consent; orderYes: boolean };
export type UserInput = { text: string; confirmId?: string };

/** Runs when a user message arrives, before the model sees it. */
export function beginTurn(g: Gate, input: UserInput, lastAssistantText: string): Turn {
  g.turn++;
  const p = g.pending;
  const consent: Consent = input.confirmId ? (p?.id === input.confirmId ? 'yes' : 'other') : classifyConsent(input.text, p?.total);
  // A typed yes answers Genie's last message, so that message must have shown the total and asked about this order. The button does both.
  const orderYes = !!p && consent === 'yes' && (!!input.confirmId || (amountsIn(lastAssistantText).includes(p.total) && asksToOrder(lastAssistantText)));
  if (p) {
    if (orderYes) p.yeses++;
    else if (consent === 'no') g.pending = null;
    else p.yeses = 0;
  }
  const before = JSON.stringify([g.budget, g.avoid, g.diet]);
  g.budget = statedBudget(input.text) ?? g.budget;
  g.moneyHint ||= hintsAtMoney(input.text);
  g.avoid = [...new Set([...g.avoid, ...statedAllergens(input.text)])].sort();
  const diet = statedDiet(input.text);
  if (diet) g.diet = stricterDiet(diet, g.diet);
  // The preview was checked against the old limits. A new one is needed, and it will carry the new limits.
  if (before !== JSON.stringify([g.budget, g.avoid, g.diet])) g.pending = null;
  return { text: input.text, lastAssistantText, consent, orderYes };
}

const lastQuestion = (text: string) => text.match(/[^.!?।\n]*\?/g)?.at(-1) ?? '';
/** Whether the last question, if there is one, is about placing this order. "₹343. Want dessert too?" is not. */
function asksToOrder(text: string): boolean {
  const q = lastQuestion(text).toLowerCase();
  if (!q) return true; // "Reply yes to confirm."
  return /\b(confirm|proceed|go ahead|book|manga|mangwa|order(?! (a|an|some|any)\b)|place (it|this|that|the|your|my|an) ?)|ऑर्डर|कन्फर्म|कंफर्म|पुष्टि|मंगा|मंगवा/.test(q)
    || /(\b(ok|okay|good|right|correct|fine|acceptable|sure|theek|thik|sahi)|ठीक|सही)( hai| hain| है| with you| for you| to you)?\s*\?$/.test(q)
    ? !/\b(too|also|else|another|add|instead|change|swap|desserts?|drinks?|sides?|bhi|aur|anything|something)\b|(?<!once )\bmore\b|(^|\s)(और|भी)(?=\s)|जोड़/.test(q) : false;
}

type Args = Record<string, unknown>;
type Decision = { args: Args } | { reject: string };

/**
 * How far this message lets the model raise the user's limit. Naming a new limit is handled in beginTurn.
 * Otherwise the user must accept an amount Genie showed: the exact total the server refused, or else the smallest
 * amount above the limit. Models like to round up (₹544 becomes ₹600), and may mention other prices.
 */
function agreedBudget(g: Gate, t: Turn): number {
  const shown = amountsIn(t.lastAssistantText).filter((n) => n > g.budget!);
  const accepted = acceptedAmount(t.text);
  if (accepted !== null && shown.includes(accepted)) return accepted;
  if (t.consent !== 'yes' || !shown.length) return 0;
  return g.overTotal && shown.includes(g.overTotal) ? g.overTotal : Math.min(...shown);
}

/** The user asks to cancel, as opposed to "don't cancel" or "what is the cancellation policy". */
const asksToCancel = (text: string) => /\b(cancel|radd|band kar|mat bhej)|रद्द|कैंसल/i.test(text) && !/\bcancellation|\b(if|policy|fees?|charges?)\b|\b(don'?t|do not|not|never|mat|nahi|nahin)\s+(\w+\s+){0,2}cancel|\bcancel\s+(mat|nahi|nahin|na)\b/i.test(text.replace(/’/g, "'"));

/** Runs before every tool call. Rejections go back to the model as a tool error it can act on. */
export function beforeTool(g: Gate, t: Turn, name: string, args: Args): Decision {
  if (name === 'place_order') {
    const p = g.pending;
    if (!p) return { reject: 'NO_PREVIEW: There is no current preview. Call preview_order, show it and ask the user to confirm. Do not call place_order in this turn.' };
    if (p.turn >= g.turn) return { reject: 'NEEDS_USER_YES: The user has not answered this preview yet. Stop calling tools, show the preview and ask them to confirm.' };
    if (t.consent === 'yes' && !t.orderYes) return { reject: `TOTAL_NOT_SHOWN: The user said yes, but your last message did not show the total, or its last question was about something else. Show the restaurant, items and total of ₹${p.total}, and ask them to confirm the order. Do not call place_order again in this turn.` };
    if (!t.orderYes) return { reject: 'NEEDS_USER_YES: The latest user message is not a clear yes to the preview. Handle what they said, or ask them to reply yes.' };
    if (p.requiresExtra && p.yeses < 2) return { reject: `SECOND_CONFIRMATION: The total is ₹${p.total}, above ₹2,000. The first yes is recorded. Tell the user the exact amount again and ask them to confirm once more. Do not call place_order again in this turn.` };
    return { args: { confirmation_id: p.id, ...(p.requiresExtra ? { confirmed_total: p.total } : {}) } };
  }
  if (name === 'cancel_order' && !asksToCancel(t.text) && !(t.consent === 'yes' && /\bcancel|radd/i.test(lastQuestion(t.lastAssistantText)))) {
    return { reject: 'NOT_REQUESTED: The user did not ask to cancel in their latest message. Ask them first.' };
  }
  if (name === 'search_restaurants' || name === 'get_menu' || name === 'add_to_cart' || name === 'preview_order') {
    const out: Args = { ...args };
    const avoid = [...new Set([...(Array.isArray(args.avoid_allergens) ? (args.avoid_allergens as string[]) : []), ...g.avoid])];
    if (avoid.length) out.avoid_allergens = avoid;
    if (g.diet) out.diet = stricterDiet(g.diet, args.diet as Diet | undefined);
    if (name === 'add_to_cart' || name === 'preview_order') {
      let asked = typeof args.budget === 'number' ? args.budget : null;
      if (asked !== null && g.budget !== null && asked > g.budget) {
        asked = Math.min(asked, agreedBudget(g, t));
        if (asked <= g.budget) return { reject: `BUDGET_NOT_AGREED: The user's limit is ₹${g.budget}. Tell them the exact cart total and ask whether that amount is acceptable.` };
        g.budget = asked;
      }
      // A budget nobody mentioned is invented by the model. If the user did talk about money, trust it: it can only be stricter.
      if (asked !== null && g.budget === null && g.moneyHint) g.budget = asked;
      if (g.budget !== null) out.budget = asked !== null ? Math.min(asked, g.budget) : g.budget;
      else delete out.budget;
    }
    return { args: out };
  }
  return { args };
}

/** Runs after every tool call the gate let through. */
export function afterTool(g: Gate, name: string, ok: boolean, result: Record<string, any> | string): void {
  if (!ok) {
    const over = /^OVER_STATED_BUDGET: The total is ₹(\d+)/.exec(String(result));
    if (over) g.overTotal = Number(over[1]);
    return;
  }
  if (typeof result === 'string') return;
  if (name === 'preview_order') {
    g.overTotal = null;
    g.pending = { id: result.confirmation_id, total: result.total, requiresExtra: result.requires_extra_confirmation, turn: g.turn, yeses: 0 };
  } else if (name === 'add_to_cart' || name === 'update_cart_item' || name === 'remove_from_cart') {
    g.pending = g.overTotal = null;
  } else if (name === 'place_order') {
    // The budget was for this order. An allergy or diet the user mentioned still holds for the next one.
    Object.assign(g, { pending: null, budget: null, overTotal: null, moneyHint: false });
  }
}
