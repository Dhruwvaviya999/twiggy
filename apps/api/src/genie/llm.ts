import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogle } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import type { LanguageModelV4 } from '@ai-sdk/provider';
import type { LanguageModel } from 'ai';

/**
 * Models are tried in order. All support tool calling (checked against each provider's docs and API on 2026-12-26).
 * The Gemini "lite" models come first because the larger ones often answered 503 "high demand" on the free tier.
 */
const PROVIDERS = {
  google: { models: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-helium'], key: 'GOOGLE_GENERATIVE_AI_API_KEY', make: (apiKey: string) => createGoogle({ apiKey }) },
  groq: { models: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'], key: 'GROQ_API_KEY', make: (apiKey: string) => createGroq({ apiKey }) },
  anthropic: { models: ['claude-haiku-5-5'], key: 'ANTHROPIC_API_KEY', make: (apiKey: string) => createAnthropic({ apiKey }) },
} as const;
type Provider = keyof typeof PROVIDERS;

export type Llm = { model: LanguageModel; name: string; /** How many calls each model answered */ served?: Map<string, number> };

const START_TIMEOUT_MS = 12_000;
/** A model that just failed goes to the back of the line for this long. One reply takes several calls, and each would wait for it again. */
const REST_MS = 60_000;
type Named = { name: string; model: LanguageModelV4 };

/** Worth trying another model for: overloaded, rate limited, unknown model, or no answer. Not for a bad request. */
const isTransient = (e: unknown) => {
  const status = (e as { statusCode?: number } | null)?.statusCode;
  return status === undefined || status === 404 || status === 408 || status === 429 || status >= 500;
};

type StreamResult = Awaited<ReturnType<LanguageModelV4['doStream']>>;
type Part = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

/** Waits for the first real content of a stream. Overloaded models may accept a request, then fail or say nothing. */
async function started(result: StreamResult, signal: AbortSignal): Promise<StreamResult> {
  const reader = result.stream.getReader();
  const held: Part[] = [];
  const aborted = new Promise<never>((_, no) => { signal.addEventListener('abort', () => no(signal.reason), { once: true }); });
  aborted.catch(() => {});
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), aborted]);
      if (done) break;
      if (value.type === 'error') throw value.error;
      held.push(value);
      if (value.type !== 'stream-start' && value.type !== 'response-metadata' && value.type !== 'raw') break;
    }
  } catch (e) { reader.cancel(e).catch(() => {}); throw e; }
  return { ...result, stream: new ReadableStream<Part>({
    async pull(c) {
      if (held.length) { c.enqueue(held.shift()!); return; }
      const { done, value } = await reader.read();
      if (done) c.close(); else c.enqueue(value);
    },
    cancel: (reason) => reader.cancel(reason),
  }) };
}

/** One model made of several: moves on when a model fails or does not start answering in time. */
export function withFallback(chain: Named[], startTimeoutMs = START_TIMEOUT_MS): Llm {
  const served = new Map<string, number>(), restingUntil = new Map<string, number>();
  const attempt = async <T>(outer: AbortSignal | undefined, call: (m: LanguageModelV4, signal: AbortSignal) => PromiseLike<T>): Promise<T> => {
    let first: unknown;
    const now = Date.now(), resting = (m: Named) => (restingUntil.get(m.name) ?? 0) > now;
    for (const { name, model } of [...chain.filter((m) => !resting(m)), ...chain.filter(resting)]) {
      // The timer covers only the wait for an answer to start. A stream that has started may take its time.
      const late = new AbortController();
      const timer = setTimeout(() => late.abort(new Error(`${name} did not answer in ${startTimeoutMs / 1000} s (overloaded)`)), startTimeoutMs);
      try {
        const result = await call(model, outer ? AbortSignal.any([outer, late.signal]) : late.signal);
        served.set(name, (served.get(name) ?? 0) + 1);
        return result;
      } catch (e) {
        if (outer?.aborted || !isTransient(e)) throw e;
        restingUntil.set(name, Date.now() + REST_MS);
        console.warn(`${name}: ${String((e as Error).message).slice(0, 120)}`);
        // The SDK retries with backoff when the whole chain fails, and needs a real API error for that.
        if (first === undefined || (e as { isRetryable?: boolean }).isRetryable) first = e;
      } finally { clearTimeout(timer); }
    }
    throw first;
  };
  const head = chain[0]!;
  const model: LanguageModelV4 = {
    specificationVersion: 'v4', provider: head.model.provider, modelId: head.model.modelId, supportedUrls: head.model.supportedUrls,
    doGenerate: (o) => attempt(o.abortSignal, (m, abortSignal) => m.doGenerate({ ...o, abortSignal })),
    doStream: (o) => attempt(o.abortSignal, async (m, abortSignal) => started(await m.doStream({ ...o, abortSignal }), abortSignal)),
  };
  return { model, name: head.name, served };
}

/** LLM_PROVIDER goes first, LLM_MODEL (optional) before its defaults. Any other provider with a key is a backup. */
export function llmFromEnv(env: NodeJS.ProcessEnv = process.env): Llm | null {
  const main = (env.LLM_PROVIDER || 'google') as Provider;
  if (!PROVIDERS[main]) throw new Error(`LLM_PROVIDER must be one of ${Object.keys(PROVIDERS).join(', ')}`);
  const order = [main, ...(Object.keys(PROVIDERS) as Provider[]).filter((p) => p !== main)];
  const chain = order.flatMap((p): Named[] => {
    const { key, make, models } = PROVIDERS[p], apiKey = env[key];
    if (!apiKey) return [];
    const provider = make(apiKey) as (model: string) => LanguageModelV4;
    const names = p === main && env.LLM_MODEL ? [env.LLM_MODEL, ...models.filter((m) => m !== env.LLM_MODEL)] : models;
    return names.map((m) => ({ name: `${p}/${m}`, model: provider(m) }));
  });
  return chain.length ? withFallback(chain) : null;
}
