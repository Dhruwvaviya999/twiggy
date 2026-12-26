import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogle } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import type { LanguageModel } from 'ai';

/** Defaults checked against each provider's model list on 2026-12-26: all support tool calling. Prices are USD per 1M tokens. */
const PROVIDERS = {
  google: { model: 'gemini-helium', key: 'GOOGLE_GENERATIVE_AI_API_KEY', make: (apiKey: string, m: string) => createGoogle({ apiKey })(m) },
  groq: { model: 'openai/gpt-oss-120b', key: 'GROQ_API_KEY', make: (apiKey: string, m: string) => createGroq({ apiKey })(m) },
  anthropic: { model: 'claude-haiku-5-5', key: 'ANTHROPIC_API_KEY', make: (apiKey: string, m: string) => createAnthropic({ apiKey })(m) },
} as const;

export type Llm = { model: LanguageModel; name: string };

export function llmFromEnv(env: NodeJS.ProcessEnv = process.env): Llm | null {
  const name = (env.LLM_PROVIDER || 'google') as keyof typeof PROVIDERS;
  const p = PROVIDERS[name];
  if (!p) throw new Error(`LLM_PROVIDER must be one of ${Object.keys(PROVIDERS).join(', ')}`);
  const key = env[p.key];
  if (!key) return null;
  const model = env.LLM_MODEL || p.model;
  return { model: p.make(key, model), name: `${name}/${model}` };
}
