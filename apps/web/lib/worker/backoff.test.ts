import { describe, expect, it } from "vitest";
import { createIdleBackoff, createIntervalGate, createLaneWakeup } from "./backoff";

describe("M20.1F worker backoff, wake-up and interval gate", () => {
  it("backs off exponentially when idle and resets immediately on work", () => {
    const b = createIdleBackoff({ baseMs: 3000, maxMs: 20000, factor: 2 });
    expect(b.next(false)).toBe(3000);
    expect(b.next(false)).toBe(6000);
    expect(b.next(false)).toBe(12000);
    expect(b.next(false)).toBe(20000);
    expect(b.next(false)).toBe(20000);
    expect(b.next(true)).toBe(3000);
    expect(b.next(false)).toBe(3000);
    expect(b.next(false)).toBe(6000);
  });

  it("wakes sleeping lanes immediately and preserves wake signals emitted mid-tick", async () => {
    const wakeup = createLaneWakeup<"studio" | "packages">();
    const t0 = Date.now();
    setTimeout(() => wakeup.notify("studio"), 20);
    const woken = await wakeup.wait("studio", 5000);
    expect(woken).toBe(true);
    expect(Date.now() - t0).toBeLessThan(500);

    // Mid-tick wake: notify before wait resolves immediately on next wait.
    wakeup.notify("packages");
    const immediate = await wakeup.wait("packages", 5000);
    expect(immediate).toBe(true);

    // Abort exits cleanly without waiting.
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 15);
    const aborted = await wakeup.wait("studio", 5000, ac.signal);
    expect(aborted).toBe(false);
  });

  it("gates periodic stale-lease sweeps to at most once per interval", () => {
    const gate = createIntervalGate(60_000);
    expect(gate.due(100_000)).toBe(true);
    expect(gate.due(103_000)).toBe(false);
    expect(gate.due(159_999)).toBe(false);
    expect(gate.due(160_000)).toBe(true);
    expect(gate.due(165_000)).toBe(false);
  });
});
