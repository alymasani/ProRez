/**
 * Provider router for Application Studio AI calls: tries an ordered chain
 * (Gemini primary model → optional secondary Gemini model → authorized
 * fallback such as GPT-6 Luna) under one hard attempt cap shared by the whole
 * chain. Retries rate limits, outages and malformed replies with exponential
 * backoff + jitter; a daily-quota error parks that model until midnight
 * Pacific (when Gemini quotas reset); repeated outages open a short circuit
 * breaker. A cancelled request stops at once. Only links the caller put in the
 * chain are ever called, so free-only mode is decided when the chain is built.
 * Every attempt is returned in `usage.attempts` for the usage ledger.
 */
import type { FailureKind } from "./gemini";
import type { GenerateRequest, GenerateResult, StudioProvider, Usage } from "./providers";

export interface ChainLink {
  provider: StudioProvider;
  /** Label for telemetry and messages, e.g. "Gemini gemini-3.8-flash". */
  label: string;
  /** A reason this link must be skipped right now (e.g. a local daily cap), or null. */
  gate?: () => Promise<string | null>;
}

export interface RouterOptions {
  maxAttempts: number;
  /** Retries per link for transient failures (rate limit, outage, malformed output). */
  retriesPerLink: number;
  baseDelayMs: number;
  maxDelayMs: number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => Date;
  random?: () => number;
}

interface Breaker { openUntil: number; failures: number; reason: string }
const breakers = new Map<string, Breaker>();
export const resetBreakers = () => breakers.clear();
const key = (p: StudioProvider) => `${p.name}:${p.model}`;

/** The next midnight in America/Los_Angeles (Gemini's daily quota reset), as a Date. */
export function nextPacificMidnight(now: Date): Date {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(now).map((p) => [p.type, p.value]));
  const elapsed = ((Number(parts.hour) * 60 + Number(parts.minute)) * 60 + Number(parts.second)) * 1000 + now.getUTCMilliseconds();
  return new Date(now.getTime() - elapsed + 86_400_000);
}
export const startOfPacificDay = (now: Date) => new Date(nextPacificMidnight(now).getTime() - 86_400_000);

const defaultSleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
});

const TRANSIENT: readonly FailureKind[] = ["rate_limit", "unavailable", "malformed"];

export function routerProvider(name: "auto" | "gemini", chain: readonly ChainLink[], opts: RouterOptions): StudioProvider & { internalRetries: true } {
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? (() => new Date());
  const random = opts.random ?? Math.random;
  return {
    name,
    model: chain[0]?.provider.model ?? "none",
    internalRetries: true,
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const attempts: Usage[] = [];
      const skipped: string[] = [];
      let lastError = "No AI provider is available.";
      let firstFailure: string | null = null;
      let total = 0;
      const sum = (final: Usage, routing: Usage["routing"]): Usage => ({
        ...final,
        inputTokens: attempts.reduce((s, a) => s + a.inputTokens, 0),
        outputTokens: attempts.reduce((s, a) => s + a.outputTokens, 0),
        reasoningTokens: attempts.reduce((s, a) => s + (a.reasoningTokens ?? 0), 0),
        costUsd: attempts.reduce((s, a) => s + a.costUsd, 0),
        latencyMs: attempts.reduce((s, a) => s + (a.latencyMs ?? 0), 0),
        attempts, routing,
      });
      for (const [index, link] of chain.entries()) {
        const k = key(link.provider);
        const b = breakers.get(k);
        if (b && b.openUntil > now().getTime()) { skipped.push(`${link.label}: ${b.reason}`); firstFailure ??= `${link.label}: ${b.reason}`; continue; }
        const gated = link.gate ? await link.gate() : null;
        if (gated) { skipped.push(`${link.label}: ${gated}`); firstFailure ??= `${link.label}: ${gated}`; continue; }
        for (let tryNo = 0; tryNo <= opts.retriesPerLink; tryNo++) {
          if (total >= opts.maxAttempts) break;
          if (req.signal?.aborted) return { ok: false, error: "Cancelled.", cancelled: true, usage: sum(attempts.at(-1) ?? emptyUsage(link), undefined) };
          total++;
          const r = await link.provider.generate(req) as GenerateResult<T> & { kind?: FailureKind; retryAfterMs?: number };
          const attempt: Usage = { ...r.usage, ok: r.ok, failure: r.ok ? undefined : r.kind ?? "unavailable", route: link.label };
          attempts.push(attempt);
          if (r.ok) {
            const routing = {
              selected: link.provider.name, model: link.provider.model,
              reason: index === 0 && tryNo === 0 ? "primary" : index === 0 ? "primary after retry" : `fallback #${index}`,
              ...(firstFailure && index > 0 ? { fallbackReason: firstFailure } : {}),
            };
            breakers.delete(k);
            return { ok: true, value: r.value, usage: sum(r.usage, routing) };
          }
          if (r.cancelled || req.signal?.aborted) return { ok: false, error: "Cancelled.", cancelled: true, usage: sum(r.usage, undefined) };
          lastError = r.error;
          const kind = r.kind ?? "unavailable";
          if (kind === "quota") {
            const until = nextPacificMidnight(now());
            breakers.set(k, { openUntil: until.getTime(), failures: 0, reason: `daily quota used up (resets ${until.toISOString()})` });
            firstFailure ??= `${link.label}: daily quota used up`;
            break;
          }
          if (kind === "auth" || kind === "payment" || kind === "bad_request") {
            if (kind !== "bad_request") breakers.set(k, { openUntil: now().getTime() + 10 * 60_000, failures: 0, reason: kind === "auth" ? "API key rejected" : "payment required" });
            firstFailure ??= r.error;
            break;
          }
          if (kind === "unavailable") {
            const prev = breakers.get(k);
            const failures = (prev?.failures ?? 0) + 1;
            breakers.set(k, { openUntil: failures >= 3 ? now().getTime() + 2 * 60_000 : 0, failures, reason: "unavailable (circuit open for 2 min)" });
            if (failures >= 3) { firstFailure ??= r.error; break; }
          }
          if (!TRANSIENT.includes(kind) || tryNo === opts.retriesPerLink) { firstFailure ??= r.error; break; }
          const backoff = Math.min(opts.maxDelayMs, Math.max(r.retryAfterMs ?? 0, opts.baseDelayMs * 2 ** tryNo));
          await sleep(Math.round(backoff * (0.75 + random() * 0.5)), req.signal);
        }
        if (total >= opts.maxAttempts) break;
      }
      const note = skipped.length ? ` Skipped: ${skipped.join("; ")}.` : "";
      const capped = total >= opts.maxAttempts ? ` Stopped after ${total} attempts (PROREZ_STUDIO_MAX_ATTEMPTS).` : "";
      const final = attempts.at(-1) ?? { provider: name, model: chain[0]?.provider.model ?? null, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "" };
      return { ok: false, error: `${lastError}${note}${capped}`.slice(0, 900), usage: sum(final, undefined) };
    },
  };
}

const emptyUsage = (link: ChainLink): Usage => ({ provider: link.provider.name, model: link.provider.model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "" });
