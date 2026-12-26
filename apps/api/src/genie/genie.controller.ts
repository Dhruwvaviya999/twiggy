import { Body, Controller, Get, HttpCode, Post, Res } from '@nestjs/common';
import type { ModelMessage } from 'ai';
import { and, desc, eq, isNull, lt, or } from 'drizzle-orm';
import type { Response } from 'express';
import { z } from 'zod';
import { AppError, Ctx } from '../common/context.ts';
import { CurrentUser, openSse, Token, ZodPipe } from '../common/http.ts';
import { Limiter } from '../common/limiter.ts';
import { chats } from '../db/schema.ts';
import { OrdersService } from '../orders/orders.service.ts';
import type { User } from '../users/users.service.ts';
import { runTurn, type GenieEvent } from './agent.ts';
import { newGate, type Gate } from './gate.ts';
import type { Llm } from './llm.ts';
import { suggestions } from './suggestions.ts';

/** Which model Genie uses, and where its MCP server lives. */
export class GenieConfig {
  llm: Llm | null = null;
  mcpUrl = '';
}

type Part = { type: 'text'; text: string } | { type: 'tool'; id: string; name: string; args: unknown; ok?: boolean; ms?: number; result?: unknown };
type Entry = { role: 'user'; text: string } | { role: 'assistant'; parts: Part[]; error?: string };

const LOCK_MS = 3 * 60_000;
const Message = z.strictObject({ text: z.string().trim().min(1).max(1000), confirm_id: z.string().max(100).optional() });

function friendly(e: unknown): string {
  const s = String((e as { message?: string })?.message ?? e);
  if (/429|rate.?limit|quota|resource.?exhausted|overloaded|503/i.test(s)) return 'The AI model is rate limited right now. Wait a minute and send that again. Your cart is unchanged.';
  return 'Something went wrong while thinking. Please send that again.';
}

@Controller('api/genie')
export class GenieController {
  private readonly perUser = new Limiter(20, 60_000);
  private readonly everyone = new Limiter(4000, 86_400_000); // limits LLM use per server instance

  constructor(private readonly ctx: Ctx, private readonly orders: OrdersService, private readonly config: GenieConfig) {}

  @Get('chat')
  async chat(@CurrentUser() user: User) {
    const chat = await this.latest(user.id);
    return {
      transcript: chat.transcript, pending: publicPending(chat.gate as Gate), model: this.config.llm?.name ?? null,
      suggestions: await suggestions(this.orders, this.ctx.clock(), user),
    };
  }

  @HttpCode(200) @Post('reset')
  async reset(@CurrentUser() user: User) {
    await this.ctx.db.delete(chats).where(eq(chats.userId, user.id));
    return { ok: true };
  }

  @HttpCode(200) @Post('chat')
  async send(@CurrentUser() user: User, @Token() token: string, @Body(new ZodPipe(Message)) b: z.output<typeof Message>, @Res() res: Response) {
    const { llm, mcpUrl } = this.config;
    if (!llm) throw new AppError('NO_MODEL', 'Genie has no LLM key configured.', 'Set LLM_PROVIDER and its API key on the server. The MCP server works without one.');
    const wait = this.perUser.take(user.id) || this.everyone.take('all');
    if (wait) throw new AppError('RATE_LIMITED', 'Too many messages.', `Try again in ${wait} seconds.`, 429);

    const { id } = await this.latest(user.id);
    // One turn at a time per chat, even from two tabs: otherwise two replies would overwrite each other's gate.
    const now = new Date();
    const [chat] = await this.ctx.db.update(chats).set({ busyUntil: new Date(now.getTime() + LOCK_MS) })
      .where(and(eq(chats.id, id), or(isNull(chats.busyUntil), lt(chats.busyUntil, now)))).returning();
    if (!chat) throw new AppError('BUSY', 'Genie is still answering your last message.', 'Wait for the reply, then send this.', 409);

    const history = chat.messages as ModelMessage[], transcript = chat.transcript as Entry[], gate = chat.gate as Gate;
    const reply: Extract<Entry, { role: 'assistant' }> = { role: 'assistant', parts: [] };
    const sse = openSse(res);
    // If the browser goes away, the turn still finishes and is saved.
    const emit = (e: GenieEvent) => { record(reply.parts, e); sse.send(e.type, e); };
    let added: ModelMessage[] = [];
    try {
      added = await runTurn({
        llm, mcpUrl, token, user, now: this.ctx.clock(), history, gate, emit,
        input: { text: b.text, confirmId: b.confirm_id }, signal: AbortSignal.timeout(LOCK_MS - 10_000),
      });
    } catch (e) {
      console.error('genie turn failed:', e);
      reply.error = friendly(e);
      // Tools may already have run. Leave the model a truthful, complete history.
      const said = reply.parts.map((p) => (p.type === 'text' ? p.text : `[called ${p.name}: ${p.ok ? 'succeeded' : 'failed'}]`)).join('\n');
      added = [
        { role: 'user', content: b.text },
        { role: 'assistant', content: `${said}\n[This reply was cut off by an error. Check view_cart or track_order before continuing.]`.trim() },
      ];
      emit({ type: 'error', message: reply.error });
    }
    await this.ctx.db.update(chats).set({
      messages: [...history, ...added], transcript: [...transcript, { role: 'user', text: b.text }, reply].slice(-80), gate, busyUntil: null, updatedAt: this.ctx.clock(),
    }).where(eq(chats.id, chat.id)).catch((e) => console.error('could not save the chat:', e));
    sse.send('state', { type: 'state', pending: publicPending(gate) });
    sse.end();
  }

  private async latest(userId: string) {
    const [chat] = await this.ctx.db.select().from(chats).where(eq(chats.userId, userId)).orderBy(desc(chats.updatedAt)).limit(1);
    return chat ?? (await this.ctx.db.insert(chats).values({ userId, messages: [], transcript: [], gate: newGate(), updatedAt: this.ctx.clock() }).returning())[0]!;
  }
}

/** What the page needs for its Confirm button. */
const publicPending = (g: Gate) => g.pending && { confirmation_id: g.pending.id, total: g.pending.total, second: g.pending.requiresExtra && g.pending.yeses > 0 };

function record(parts: Part[], e: GenieEvent) {
  const last = parts.at(-1);
  if (e.type === 'text') { if (last?.type === 'text') last.text += e.delta; else parts.push({ type: 'text', text: e.delta }); }
  if (e.type === 'tool_start') parts.push({ type: 'tool', id: e.id, name: e.name, args: e.args });
  if (e.type === 'tool_end') Object.assign(parts.find((p) => p.type === 'tool' && p.id === e.id)!, { ok: e.ok, ms: e.ms, result: e.result });
}
