/**
 * Adaptive idle backoff, cross-lane in-process wake-up, and stale-sweep interval
 * gating for the background worker (M20.1F).
 *
 * Keeps active work at full responsiveness (`baseMs`, plus instant wake-up when
 * another lane queues work) while backing off idle database polling smoothly up
 * to `maxMs` and avoiding unconditional stale-lease UPDATEs on every tick.
 */

export interface IdleBackoff {
  /** Records whether the last tick performed work and returns the next sleep delay (ms). */
  next(worked: boolean): number;
  /** Returns the current delay (ms) without advancing state. */
  current(): number;
  /** Resets delay immediately to `baseMs`. */
  reset(): void;
}

export function createIdleBackoff(opts: { baseMs: number; maxMs: number; factor?: number }): IdleBackoff {
  const baseMs = Math.max(100, Math.floor(opts.baseMs));
  const maxMs = Math.max(baseMs, Math.floor(opts.maxMs));
  const factor = opts.factor && opts.factor > 1 ? opts.factor : 2;
  let delayMs = baseMs;
  let idleStreak = 0;

  return {
    next(worked: boolean) {
      if (worked) {
        delayMs = baseMs;
        idleStreak = 0;
        return baseMs;
      }
      if (idleStreak === 0) {
        idleStreak = 1;
        delayMs = baseMs;
        return delayMs;
      }
      idleStreak += 1;
      delayMs = Math.min(maxMs, Math.round(delayMs * factor));
      return delayMs;
    },
    current: () => delayMs,
    reset() {
      delayMs = baseMs;
      idleStreak = 0;
    },
  };
}

export interface LaneWakeup<Lane extends string = string> {
  /** Sleeps up to `ms`, returning early (`true`) if `notify(lane)` fires or `false` on timeout/abort. */
  wait(lane: Lane, ms: number, signal?: AbortSignal): Promise<boolean>;
  /** Immediately wakes any sleeper waiting on one or more lanes (and remembers pending wake if mid-tick). */
  notify(...lanes: readonly Lane[]): void;
}

export function createLaneWakeup<Lane extends string = string>(): LaneWakeup<Lane> {
  const waiters = new Map<Lane, Set<() => void>>();
  const pending = new Set<Lane>();

  return {
    wait(lane: Lane, ms: number, signal?: AbortSignal): Promise<boolean> {
      if (signal?.aborted) return Promise.resolve(false);
      if (pending.delete(lane)) return Promise.resolve(true);
      return new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (woken: boolean) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          waiters.get(lane)?.delete(onWake);
          signal?.removeEventListener("abort", onAbort);
          resolve(woken);
        };
        const onWake = () => finish(true);
        const onAbort = () => finish(false);
        let set = waiters.get(lane);
        if (!set) {
          set = new Set();
          waiters.set(lane, set);
        }
        set.add(onWake);
        signal?.addEventListener("abort", onAbort, { once: true });
        const timer = setTimeout(() => finish(false), Math.max(0, ms));
        timer.unref?.();
      });
    },
    notify(...lanes: readonly Lane[]) {
      for (const lane of lanes) {
        const set = waiters.get(lane);
        if (set && set.size > 0) {
          for (const fn of [...set]) fn();
        } else {
          pending.add(lane);
        }
      }
    },
  };
}

export interface IntervalGate {
  /** Returns true on the first call and then at most once per `intervalMs`. */
  due(nowMs?: number): boolean;
  reset(): void;
}

export function createIntervalGate(intervalMs: number): IntervalGate {
  const gap = Math.max(1000, Math.floor(intervalMs));
  let lastRun = -Infinity;
  return {
    due(nowMs = Date.now()) {
      if (nowMs - lastRun < gap) return false;
      lastRun = nowMs;
      return true;
    },
    reset() {
      lastRun = -Infinity;
    },
  };
}

export type WorkerLane = "boards" | "automation" | "packages" | "delivery" | "studio" | "projects" | "repoSync" | "repoAi";
