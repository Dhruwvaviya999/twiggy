import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { dynamicTool, isStepCount, jsonSchema, streamText, type ModelMessage, type ToolSet } from 'ai';
import type { User } from '../users/users.service.ts';
import { afterTool, beforeTool, beginTurn, type Gate, type UserInput } from './gate.ts';
import type { Llm } from './llm.ts';
import { instructions, replyLanguage } from './prompt.ts';

export type GenieEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_start'; id: string; name: string; args: unknown }
  | { type: 'tool_end'; id: string; name: string; ok: boolean; ms: number; result: unknown }
  | { type: 'error'; message: string }
  | { type: 'done'; stats: TurnStats };
export type TurnStats = { model: string; ms: number; steps: number; toolCalls: number; inputTokens: number; outputTokens: number };

const MAX_STEPS = 12;

const textOf = (m: ModelMessage | undefined): string =>
  !m ? '' : typeof m.content === 'string' ? m.content : m.content.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('');

/** Keeps the last turns, and drops the bulky search results of all but the latest two. */
export function trimHistory(messages: ModelMessage[], keepTurns = 12, keepResults = 2): ModelMessage[] {
  const starts = messages.flatMap((m, i) => (m.role === 'user' ? [i] : []));
  const from = starts.at(-keepTurns) ?? 0, full = starts.at(-keepResults) ?? 0;
  return messages.slice(from).map((m, i) => (from + i >= full || m.role !== 'tool' ? m : {
    ...m, content: m.content.map((p) => (p.type === 'tool-result' && ['search_restaurants', 'get_menu'].includes(p.toolName)
      ? { ...p, output: { type: 'text' as const, value: '(older result removed; search again if needed)' } } : p)),
  }));
}

/** One user message in, one agent reply out. Mutates `gate`; returns the new messages to store. */
export async function runTurn(o: {
  llm: Llm; mcpUrl: string; token: string; user: User; now: Date; history: ModelMessage[]; gate: Gate; input: UserInput;
  emit: (e: GenieEvent) => void | Promise<void>; signal?: AbortSignal;
}): Promise<ModelMessage[]> {
  const started = Date.now();
  const lastAssistant = o.history.findLast((m) => m.role === 'assistant' && textOf(m));
  const turn = beginTurn(o.gate, o.input, textOf(lastAssistant));
  const userMessage: ModelMessage = { role: 'user', content: o.input.text };

  // Genie is an ordinary MCP client: same endpoint, same tools and same token rules as Cursor or Claude Desktop.
  const mcp = new Client({ name: 'genie-web', version: '1.0.0' }, { versionNegotiation: { mode: 'auto' } });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(o.mcpUrl), { requestInit: { headers: { Authorization: `Bearer ${o.token}` } } }));
  try {
    let toolCalls = 0;
    let queue: Promise<unknown> = Promise.resolve();
    const execute = async (name: string, args: Record<string, unknown>, id: string): Promise<string> => {
      toolCalls++;
      const t0 = Date.now();
      const decision = beforeTool(o.gate, turn, name, args);
      const sent = 'args' in decision ? decision.args : args;
      await o.emit({ type: 'tool_start', id, name, args: sent });
      let ok = false, text: string, result: unknown;
      if ('reject' in decision) { text = decision.reject; result = text; } else {
        try {
          const r = await mcp.callTool({ name, arguments: sent }, { signal: o.signal });
          ok = !r.isError;
          text = r.content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n');
          result = ok ? r.structuredContent : text;
          afterTool(o.gate, name, ok, ok ? (r.structuredContent as Record<string, unknown>) : text);
        } catch (e) {
          console.error(`tool ${name} failed:`, e);
          text = result = 'TOOL_UNAVAILABLE: The tool could not be reached. Try once more, then tell the user.';
        }
      }
      await o.emit({ type: 'tool_end', id, name, ok, ms: Date.now() - t0, result });
      return text;
    };

    const { tools: listed } = await mcp.listTools();
    const tools: ToolSet = Object.fromEntries(listed.map((t) => [t.name, dynamicTool({
      description: t.description, inputSchema: jsonSchema(t.inputSchema as Parameters<typeof jsonSchema>[0]),
      // One at a time, in the order the model asked, so an add and a preview in one step cannot race.
      execute: (args, { toolCallId }) => {
        const run = queue.then(() => execute(t.name, (args ?? {}) as Record<string, unknown>, toolCallId));
        queue = run.catch(() => {});
        return run;
      },
    })]));

    // The button is an exact, explicit yes, so go straight to place_order. The gate still decides.
    const p = o.gate.pending;
    const buttonOrder = !!o.input.confirmId && turn.orderYes && p && (!p.requiresExtra || p.yeses >= 2);

    const language = replyLanguage([o.input.text, ...o.history.filter((m) => m.role === 'user').map(textOf).reverse()]);
    const result = streamText({
      model: o.llm.model, instructions: instructions(o.user, o.now, language), tools,
      // The reminder is not stored. Without it, small models keep the language of their earlier replies.
      messages: [...trimHistory(o.history), { ...userMessage, content: `${o.input.text}\n\n(Reply in ${language}.)` }],
      stopWhen: isStepCount(MAX_STEPS), maxRetries: 3, reasoning: 'low', abortSignal: o.signal,
      prepareStep: ({ stepNumber }) => (buttonOrder && stepNumber === 0 ? { toolChoice: { type: 'tool', toolName: 'place_order' } } : {}),
      onError: () => {}, // reported below, from the stream
    });
    let said = false;
    for await (const part of result.stream) {
      if (part.type === 'text-start' && said) await o.emit({ type: 'text', delta: '\n\n' });
      if (part.type === 'text-delta' && part.text) { said = true; await o.emit({ type: 'text', delta: part.text }); }
      if (part.type === 'error') throw part.error;
    }
    const [usage, steps, messages] = await Promise.all([result.usage, result.steps, result.responseMessages]);
    if (!said) await o.emit({ type: 'text', delta: 'Sorry, I lost my train of thought. Could you say that again?' });
    await o.emit({ type: 'done', stats: { model: o.llm.name, ms: Date.now() - started, steps: steps.length, toolCalls, inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0 } });
    return [userMessage, ...messages];
  } finally {
    await mcp.close().catch(() => {});
  }
}
