import type { Db } from '../db/client.ts';
import type { Clock } from '../domain/hours.ts';

/** Everything the services depend on, as one injectable. Tests and evals provide their own clock. */
export abstract class Ctx {
  abstract readonly db: Db;
  abstract readonly clock: Clock;
  abstract readonly simSecondsPerMinute: number;
}

/** An expected failure. `next` tells an assistant (or a person) how to recover. */
export class AppError extends Error {
  readonly code: string;
  readonly next: string;
  readonly status: 400 | 401 | 403 | 404 | 409 | 422 | 429;
  constructor(code: string, message: string, next: string, status: AppError['status'] = 422) {
    super(message);
    this.code = code; this.next = next; this.status = status;
  }
}

/** Postgres refuses text with a NUL byte. That is the caller's mistake, not ours. */
export function asAppError(e: unknown): unknown {
  const code = (e as { code?: string })?.code ?? (e as { cause?: { code?: string } })?.cause?.code;
  return code === '22021' || code === '22P05' ? new AppError('BAD_REQUEST', 'The text contains a character that is not allowed.', 'Remove it and try again.', 400) : e;
}
