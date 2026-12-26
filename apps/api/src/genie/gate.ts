import type { Diet } from '../domain/diet.ts';
import { stricterDiet } from '../domain/diet.ts';
import { statedAllergens, statedBudget, statedDiet } from '../domain/request-text.ts';
import { classifyConsent, type Consent } from './consent.ts';

/** Per-chat state kept in the database. The model can neither see nor change it. */
export type Gate = {
  turn: number;
  /** The preview the user has on screen, and how many separate messages said yes to it. */
  pending: { id: string; total: number; requiresExtra: boolean; turn: number; yeses: number } | null;
  /** Limits read from the user's own words by code, so they hold even if the model forgets to pass them. */
  budget: number | null; avoid: string[]; diet: Diet | null;
};
export const newGate = (): Gate => ({ turn: 0, pending: null, budget: null, avoid: [], diet: null });

export type Turn = { text: string; lastAssistantText: string; consent: Consent };
export type UserInput = { text: string; confirmId?: string };

/** Runs when a user message arrives, before the model sees it. */
export function beginTurn(g: Gate, input: UserInput, lastAssistantText: string): Turn {
  g.turn++;
  const p = g.pending;
  const consent: Consent = input.confirmId ? (p?.id === input.confirmId ? 'yes' : 'other') : classifyConsent(input.text, p?.total);
  if (p) {
    if (consent === 'yes') p.yeses++;
    else if (consent === 'no') g.pending = null;
    else p.yeses = 0;
  }
  g.budget = statedBudget(input.text) ?? g.budget;
  g.avoid = [...new Set([...g.avoid, ...statedAllergens(input.text)])].sort();
  const diet = statedDiet(input.text);
  if (diet) g.diet = stricterDiet(diet, g.diet);
  return { text: input.text, lastAssistantText, consent };
}

type Args = Record<string, unknown>;
type Decision = { args: Args } | { reject: string };
const mentions = (text: string, n: number) => (text.replace(/(\d),(?=\d)/g, '$1').match(/\d+/g) ?? []).some((x) => Number(x) === n);

/** Runs before every tool call. Rejections go back to the model as a tool error it can act on. */
export function beforeTool(g: Gate, t: Turn, name: string, args: Args): Decision {
  if (name === 'place_order') {
    const p = g.pending;
    if (!p) return { reject: 'NO_PREVIEW: There is no current preview. Call preview_order, show it and ask the user to confirm. Do not call place_order in this turn.' };
    if (p.turn >= g.turn) return { reject: 'NEEDS_USER_YES: The user has not answered this preview yet. Stop calling tools, show the preview and ask them to confirm.' };
    if (t.consent !== 'yes') return { reject: 'NEEDS_USER_YES: The latest user message is not a clear yes to the preview. Handle what they said, or ask them to reply yes.' };
    if (p.requiresExtra && p.yeses < 2) return { reject: `SECOND_CONFIRMATION: The total is ₹${p.total}, above ₹2,000. The first yes is recorded. Tell the user the exact amount again and ask them to confirm once more. Do not call place_order again in this turn.` };
    return { args: { confirmation_id: p.id, ...(p.requiresExtra ? { confirmed_total: p.total } : {}) } };
  }
  if (name === 'cancel_order' && !/\b(cancel|cancelled|canceled|radd|band kar|mat bhej)|रद्द|कैंसल/i.test(t.text) && t.consent !== 'yes') {
    return { reject: 'NOT_REQUESTED: The user did not ask to cancel in their latest message. Ask them first.' };
  }
  if (name === 'search_restaurants' || name === 'add_to_cart' || name === 'preview_order') {
    const out: Args = { ...args };
    const avoid = [...new Set([...(Array.isArray(args.avoid_allergens) ? (args.avoid_allergens as string[]) : []), ...g.avoid])];
    if (avoid.length) out.avoid_allergens = avoid;
    if (g.diet) out.diet = stricterDiet(g.diet, args.diet as Diet | undefined);
    if (name !== 'search_restaurants') {
      const asked = typeof args.budget === 'number' ? args.budget : null;
      if (asked !== null && g.budget !== null && asked > g.budget) {
        // A higher limit must come from the user: they wrote the number, or said yes to it.
        const agreed = mentions(t.text, asked) || (t.consent === 'yes' && mentions(t.lastAssistantText, asked));
        if (!agreed) return { reject: `BUDGET_NOT_AGREED: The user's limit is ₹${g.budget}. Ask them whether ₹${asked} is acceptable before raising it.` };
        g.budget = asked;
      }
      if (asked !== null && g.budget === null && !mentions(t.text, asked) && !mentions(t.lastAssistantText, asked)) delete out.budget; // invented by the model
      else if (g.budget !== null) out.budget = asked !== null ? Math.min(asked, g.budget) : g.budget;
    }
    return { args: out };
  }
  return { args };
}

/** Runs after every successful tool call. */
export function afterTool(g: Gate, name: string, result: Record<string, any>): void {
  if (name === 'preview_order') {
    g.pending = { id: result.confirmation_id, total: result.total, requiresExtra: result.requires_extra_confirmation, turn: g.turn, yeses: 0 };
  } else if (name === 'add_to_cart' || name === 'update_cart_item' || name === 'remove_from_cart') {
    g.pending = null;
  } else if (name === 'place_order') {
    Object.assign(g, { pending: null, budget: null, avoid: [], diet: null });
  }
}
