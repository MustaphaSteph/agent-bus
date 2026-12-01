import { setTimeout as delay } from "node:timers/promises";
import { BusError } from "../util/errors.js";

/** Capped exponential backoff with jitter: 0.5-1.0 x min(30s, 1s * 2^failures). */
export function reconnectDelayMs(failures: number, random: () => number = Math.random): number {
  const base = Math.min(30000, 1000 * 2 ** Math.min(Math.max(failures, 0), 5));
  return Math.round(base * (0.5 + random() * 0.5));
}

export interface LocalListenerMessage { id: number }

export interface LocalListenerOptions<M extends LocalListenerMessage> {
  receive: () => Promise<M[]>;
  /** Called after each message is printed; today's CLI acknowledges right after printing. */
  deliver: (message: M) => void | Promise<void>;
  signal?: AbortSignal;
  onError?: (error: unknown, retryInMs: number) => void;
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
}

/**
 * Keeps `agent-bus listen` alive across transient failures (for example a locked
 * database). Bus validation errors such as an unknown agent are not transient and stop the loop.
 */
export async function runLocalListener<M extends LocalListenerMessage>(options: LocalListenerOptions<M>): Promise<void> {
  const wait = options.wait ?? (async (ms, signal) => { await delay(ms, undefined, { signal }); });
  let failures = 0;
  while (!options.signal?.aborted) {
    try {
      const messages = await options.receive();
      failures = 0;
      // A failure on one message must not strand the rest of an already leased batch.
      let failed: unknown;
      for (const message of messages) {
        try { await options.deliver(message); } catch (error) { failed ??= error; }
      }
      if (failed !== undefined) throw failed;
    } catch (error) {
      if (options.signal?.aborted) return;
      if (error instanceof BusError) throw error;
      const retryInMs = reconnectDelayMs(failures++, options.random);
      options.onError?.(error, retryInMs);
      try { await wait(retryInMs, options.signal); } catch { if (options.signal?.aborted) return; throw error; }
    }
  }
}

/** "claimed 12s ago, expires in 48s" style text for a lease. */
export function describeClaim(claim: { claimed_at: number | null; claim_deadline: number | null }, nowMs: number): string {
  const span = (ms: number) => {
    const s = Math.max(0, Math.round(ms / 1000));
    return s < 120 ? `${s}s` : s < 7200 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`;
  };
  const age = claim.claimed_at === null ? "claim start unknown" : `claimed ${span(nowMs - claim.claimed_at)} ago`;
  if (claim.claim_deadline === null) return age;
  const left = claim.claim_deadline - nowMs;
  return `${age}, ${left > 0 ? `expires in ${span(left)}` : "expired"}`;
}
