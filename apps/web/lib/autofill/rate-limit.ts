/**
 * M20: brute-force brake for extension pairing. Counts failed attempts in a fixed window, per process
 * (the owner runs one web server). Pairing codes are 80-bit, single-use and expire after 10 minutes, so this only
 * caps noise; while it is engaged even a correct code waits until the window ends (fail closed).
 */
export interface FailureBrake {
  blocked(now?: number): boolean;
  fail(now?: number): void;
}

export function createFailureBrake(opts: { limit: number; windowMs: number }): FailureBrake {
  let start = Number.NEGATIVE_INFINITY;
  let failures = 0;
  const roll = (now: number) => {
    if (now - start >= opts.windowMs) { start = now; failures = 0; }
  };
  return {
    blocked(now = Date.now()) { roll(now); return failures >= opts.limit; },
    fail(now = Date.now()) { roll(now); failures++; },
  };
}
