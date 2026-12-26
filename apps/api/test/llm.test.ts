import { APICallError, generateText, streamText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { withFallback } from '../src/genie/llm.ts';

const says = (text: string) => new MockLanguageModelV4({ doGenerate: async () => ({ content: [{ type: 'text', text }], finishReason: { unified: 'stop', raw: undefined }, usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } }, warnings: [] }) as any });
const fails = (statusCode: number) => new MockLanguageModelV4({ doGenerate: async () => { throw new APICallError({ message: `HTTP ${statusCode}`, statusCode, url: '', requestBodyValues: {} }); } });
const hangs = () => new MockLanguageModelV4({ doGenerate: ({ abortSignal }) => new Promise((_, no) => abortSignal!.addEventListener('abort', () => no(abortSignal!.reason))) });
const ask = (...models: MockLanguageModelV4[]) => generateText({ model: withFallback(models.map((model, i) => ({ name: `m${i}`, model })), 50).model, prompt: 'hi', maxRetries: 0 }).then((r) => r.text);

describe('model fallback', () => {
  it('moves on when a model is overloaded, rate limited, gone or silent', async () => {
    for (const bad of [fails(503), fails(429), fails(404), hangs()]) expect(await ask(bad, says('backup'))).toBe('backup');
  });
  it('moves on when a stream fails or goes silent before any content', async () => {
    const stream = (parts: any[], end = true) => new MockLanguageModelV4({ doStream: async () => ({ stream: new ReadableStream({ start(c) { parts.forEach((p) => c.enqueue(p)); if (end) c.close(); } }) }) as any });
    const start = { type: 'stream-start', warnings: [] };
    const good = stream([start, { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'back' }, { type: 'text-delta', id: 't', delta: 'up' }, { type: 'text-end', id: 't' },
      { type: 'finish', finishReason: { unified: 'stop', raw: undefined }, usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } }]);
    for (const bad of [stream([start], false), stream([start, { type: 'error', error: new Error('overloaded') }])]) {
      const { model } = withFallback([{ name: 'bad', model: bad }, { name: 'good', model: good }], 50);
      expect(await streamText({ model, prompt: 'hi', maxRetries: 0 }).text).toBe('backup');
    }
  });
  it('does not ask a model that just failed again on the next call', async () => {
    const bad = fails(429), { model } = withFallback([{ name: 'bad', model: bad }, { name: 'good', model: says('backup') }], 50);
    for (let i = 0; i < 3; i++) expect((await generateText({ model, prompt: 'hi', maxRetries: 0 })).text).toBe('backup');
    expect(bad.doGenerateCalls).toHaveLength(1);
  });
  it('uses the first model when it works', async () => expect(await ask(says('first'), says('backup'))).toBe('first'));
  it('does not hide a bad request, and reports when all fail', async () => {
    await expect(ask(fails(400), says('backup'))).rejects.toThrow('HTTP 400');
    await expect(ask(fails(503), hangs())).rejects.toThrow('HTTP 503');
  });
});
