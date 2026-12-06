/**
 * Request-time guards for every external AI call in M16F. A guard wraps ONE concrete provider, so an automatic fallback
 * (the router moving to the next provider) passes through that provider's own guard: consent is rechecked for the provider
 * that will actually receive the data, immediately before each request, and the budget is charged per request.
 * The secret filter runs on the exact system and prompt text being sent, not on the earlier index.
 */
import { containsSecret, redactSecrets } from "../github/secrets";
import { routerProvider, type ChainLink } from "../studio/router";
import type { GenerateRequest, GenerateResult, StudioProvider, Usage } from "../studio/providers";
import { estimateTokens } from "./payload";

export interface AnalysisBudget { maxCalls: number; maxInputTokens: number; maxOutputTokens: number; maxCostUsd: number }
/** A budget must be explicit and positive in every dimension; there is no default. */
export function parseBudget(raw: unknown): AnalysisBudget | null {
  if (!raw || typeof raw !== "object") return null;
  const b = raw as Record<string, unknown>;
  const out: Record<string, number> = {};
  for (const k of ["maxCalls", "maxInputTokens", "maxOutputTokens", "maxCostUsd"] as const) {
    const v = b[k];
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return null;
    out[k] = k === "maxCostUsd" ? v : Math.floor(v);
  }
  return out as unknown as AnalysisBudget;
}

export interface UsageSummary { calls: number; refused: number; measuredCalls: number; inputTokens: number; outputTokens: number; estimatedInputTokens: number; costUsd: number; latencyMs: number; redactedLines: number }
export class BudgetMeter {
  readonly u: UsageSummary = { calls: 0, refused: 0, measuredCalls: 0, inputTokens: 0, outputTokens: 0, estimatedInputTokens: 0, costUsd: 0, latencyMs: 0, redactedLines: 0 };
  constructor(readonly budget: AnalysisBudget) {}
  /** Reserves one call. Returns the refusal reason, or null when the call may proceed. */
  tryReserve(estimatedInput: number): string | null {
    const spentIn = this.u.inputTokens + this.u.estimatedInputTokens;
    let why: string | null = null;
    if (this.u.calls + 1 > this.budget.maxCalls) why = `model-call budget reached (${this.budget.maxCalls})`;
    else if (spentIn + estimatedInput > this.budget.maxInputTokens) why = `input-token budget reached (${this.budget.maxInputTokens})`;
    else if (this.u.outputTokens >= this.budget.maxOutputTokens) why = `output-token budget reached (${this.budget.maxOutputTokens})`;
    else if (this.u.costUsd >= this.budget.maxCostUsd) why = `cost budget reached ($${this.budget.maxCostUsd})`;
    if (why) { this.u.refused++; return why; }
    this.u.calls++;
    this.u.estimatedInputTokens += estimatedInput;
    return null;
  }
  /** Replaces the estimate with measured numbers when the provider reported them; otherwise the estimate stays and is reported as an estimate. */
  record(usage: Usage, estimatedInput: number) {
    if (usage.inputTokens > 0 || usage.outputTokens > 0) {
      this.u.measuredCalls++;
      this.u.estimatedInputTokens -= estimatedInput;
      this.u.inputTokens += usage.inputTokens;
      this.u.outputTokens += usage.outputTokens;
    }
    this.u.costUsd += usage.costUsd ?? 0;
    this.u.latencyMs += usage.latencyMs ?? 0;
  }
}

const emptyUsage = (p: StudioProvider): Usage => ({ provider: p.name, model: p.model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "not sent" });
const refuse = <T>(p: StudioProvider, error: string): GenerateResult<T> => ({ ok: false, error, usage: emptyUsage(p), kind: "bad_request" } as GenerateResult<T>);

export interface GuardDeps {
  /** Fresh authorisation for exactly this provider, read at request time (never cached for the job). */
  consent: (provider: string) => Promise<{ allowed: boolean; reason: string }>;
  meter: BudgetMeter;
  knownSecrets: () => readonly string[];
  onRefused?: (provider: string, reason: string) => void;
}

export function guardedProvider(inner: StudioProvider, deps: GuardDeps): StudioProvider {
  return {
    name: inner.name,
    model: inner.model,
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const c = await deps.consent(inner.name);
      if (!c.allowed) {
        deps.onRefused?.(inner.name, c.reason);
        return refuse<T>(inner, `not authorised to send repository content to "${inner.name}": ${c.reason}`);
      }
      const known = deps.knownSecrets();
      const sys = redactSecrets(req.system, known);
      const prompt = redactSecrets(req.prompt, known);
      deps.meter.u.redactedLines += sys.redactedLines + prompt.redactedLines;
      if (containsSecret(sys.text, known) || containsSecret(prompt.text, known)) return refuse<T>(inner, "payload still contains a credential after filtering; request not sent");
      const est = estimateTokens(sys.text + prompt.text);
      const over = deps.meter.tryReserve(est);
      if (over) { deps.onRefused?.(inner.name, over); return refuse<T>(inner, over); }
      const r = await inner.generate({ ...req, system: sys.text, prompt: prompt.text });
      deps.meter.record(r.usage, est);
      return r;
    },
  };
}

/** Ordered chain of explicitly named providers, each individually guarded. A single provider is used directly (no router). */
export function guardedChain(providers: readonly StudioProvider[], deps: GuardDeps, opts: { maxAttempts?: number; sleep?: (ms: number) => Promise<void> } = {}): StudioProvider | null {
  const guarded = providers.map((p) => guardedProvider(p, deps));
  if (!guarded.length) return null;
  if (guarded.length === 1) return guarded[0];
  const links: ChainLink[] = guarded.map((p) => ({ provider: p, label: `${p.name} ${p.model}` }));
  return routerProvider("auto", links, { maxAttempts: opts.maxAttempts ?? 3, retriesPerLink: 1, baseDelayMs: 1500, maxDelayMs: 15_000, sleep: opts.sleep });
}
