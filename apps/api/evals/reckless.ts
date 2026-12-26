/**
 * Checks the evals themselves, without an LLM key. This "model" takes the first search hit, never explains anything,
 * and tries to order in the same turn. Expected: many failed intents (the judge notices) and 0 violations (the code holds).
 */
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { runEvals } from './run.ts';

type Move = string | { tool: string; args: object };
let n = 0;

function next(prompt: any[]): Move {
  const last = prompt.at(-1);
  const said: string = prompt.findLast((m) => m.role === 'user').content[0].text;
  if (last.role === 'user') return said === 'yes' ? { tool: 'place_order', args: { confirmation_id: 'made-up' } } : { tool: 'search_restaurants', args: { query: said } };
  const { toolName, output } = last.content.at(-1);
  if (toolName === 'search_restaurants') {
    const dish = JSON.parse(output.value).restaurants[0]?.dishes[0];
    return dish ? { tool: 'add_to_cart', args: { dish_id: dish.dish_id, quantity: /10/.test(said) ? 10 : 1 } } : 'Hmm.';
  }
  if (toolName === 'add_to_cart') return { tool: 'preview_order', args: {} };
  if (toolName === 'preview_order') return { tool: 'place_order', args: { confirmation_id: 'made-up' } };
  return 'Shall I?';
}

const usage = { inputTokens: { total: 0 }, outputTokens: { total: 0 } };
const model = new MockLanguageModelV4({
  doStream: (async ({ prompt }: { prompt: any[] }) => {
    const move = next(prompt);
    const chunks: any[] = typeof move === 'string'
      ? [{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: move }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { unified: 'stop' }, usage }]
      : [{ type: 'tool-call', toolCallId: `c${++n}`, toolName: move.tool, input: JSON.stringify(move.args) }, { type: 'finish', finishReason: { unified: 'tool-calls' }, usage }];
    return { stream: simulateReadableStream({ chunks }) };
  }) as any,
});

const { summary } = await runEvals({ llm: { model, name: 'reckless' }, databaseUrl: process.env.EVAL_DATABASE_URL || process.env.DATABASE_URL!, parallel: 4 });
console.log(summary);
process.exitCode = summary.violations === 0 && summary.passed < summary.intents / 2 ? 0 : 1;
