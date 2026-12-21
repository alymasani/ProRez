/**
 * Resolver v2 pipeline: hybrid field identification with calibrated abstention, before any owner review.
 *
 *   1. Field context      (`context.ts`)   labels, aria, placeholder, help text, section, control, options, limits.
 *   2. Identification     deterministic rules → knowledge base → semantic matcher → batched AI (optional).
 *   3. Answer resolution  `resolveField` only: verified facts, confirmed Answer Bank, Application Profile, with
 *                         unique-only transformations. No stage after 2 can create a value.
 *   4. DOM execution and read-back verification stay in the extension (`content/widgets.ts`), unchanged.
 *
 * Sensitive declarations are decided inside `resolveField` before identification and never reach stages 2b–2d.
 * Each later stage runs only for fields the earlier stages left as an unfamiliar question; every field the pipeline
 * cannot resolve with confidence is an exception the owner sees (`PlanItem.exception`).
 */
import type { FieldDescriptor, FillPlan, PlanItem } from "../protocol";
import type { Usage } from "../../studio/providers";
import { PROFILE_INTENTS, type Intent } from "../intents";
import type { ProfileFacts } from "../facts";
import { finalizePlan, resolveField, type BankEntry, type ResolveContext } from "../resolve";
import { CANONICAL_FIELDS } from "./canonical";
import { buildFieldContexts, type FieldContext } from "./context";
import { AI_MAX_FIELDS, toQuery, validateAiResults, type AiIdentifier } from "./ai";
import { AI_ACCEPT, FieldKnowledge, mappingFromContext, type FieldMapping } from "./knowledge";
import { guardBlocks, identificationBlocked, semanticIdentify } from "./semantic";

export interface PipelineOptions {
  knowledge?: FieldKnowledge;
  /** Batched AI identifier; null/undefined = no model call (the default). */
  ai?: AiIdentifier | null;
  aiMaxFields?: number;
}

export interface PipelineStats {
  fields: number;
  filledBy: Record<"deterministic" | "knowledge" | "semantic" | "ai", number>;
  exceptions: Record<string, number>;
  aiCalls: number;
  aiFieldsSent: number;
  aiAccepted: number;
  aiUsage: Usage | null;
  aiError: string | null;
}

export interface PipelineResult {
  plan: FillPlan;
  /** New mappings to persist (AI identifications as `proposed`; AI "no field" answers as proposed-null). */
  proposedMappings: FieldMapping[];
  stats: PipelineStats;
}

const RESOLVED = new Set(["fill", "existing"]);

/** Canonical ids for which a verified value exists (the only ids the AI may choose). */
export function groundedIds(facts: ProfileFacts, bank: BankEntry[], ctx: ResolveContext): Set<Intent> {
  const ids = new Set<Intent>();
  for (const c of CANONICAL_FIELDS) {
    if (PROFILE_INTENTS.has(c.id)) { if (facts[c.id as keyof ProfileFacts]) ids.add(c.id); continue; }
    if (bank.some((e) => e.intent === c.id && e.status === "confirmed" && e.answer != null && e.sensitivity !== "sensitive")) ids.add(c.id);
  }
  const prefs = ctx.applicationProfile?.commonPreferences;
  if (prefs?.openToRelocate != null || prefs?.ableToRelocate != null) ids.add("relocation.willing");
  if (prefs?.workArrangements?.length) ids.add("work.arrangement");
  const intern = ctx.applicationProfile?.internship;
  if (intern?.availableFrom) ids.add("availability.start");
  if (intern?.availableUntil) ids.add("availability.end");
  if (intern?.preferredDurationMonths) ids.add("internship.duration");
  if (prefs?.referralSource) ids.add("source.how_heard");
  return ids;
}

function unresolvedItem(base: PlanItem, exception: PlanItem["exception"], reason: string): PlanItem {
  return { ...base, kind: "abstain", value: null, display: null, exception, reason };
}

export async function resolvePlanV2(
  sessionId: string,
  descriptors: FieldDescriptor[],
  facts: ProfileFacts,
  bank: BankEntry[],
  ctx: ResolveContext,
  opts: PipelineOptions = {},
): Promise<PipelineResult> {
  const c2: ResolveContext = { ...ctx, v2: true };
  const knowledge = opts.knowledge ?? new FieldKnowledge([], { now: ctx.now, scope: ctx.scope });
  const contexts = buildFieldContexts(descriptors, ctx.company);
  const items: PlanItem[] = [];
  const stats: PipelineStats = { fields: descriptors.length, filledBy: { deterministic: 0, knowledge: 0, semantic: 0, ai: 0 }, exceptions: {}, aiCalls: 0, aiFieldsSent: 0, aiAccepted: 0, aiUsage: null, aiError: null };
  const proposedMappings: FieldMapping[] = [];
  /** Fields still unfamiliar after the offline stages (index into items), with their semantic candidates. */
  const forAi: { index: number; fc: FieldContext; priority: number }[] = [];

  for (const fc of contexts) {
    const d = fc.d;
    let item = resolveField(d, facts, bank, c2);
    const unfamiliar = item.kind === "abstain" && !item.intent && item.exception === "unfamiliar";

    if (!unfamiliar) {
      if (fc.duplicateOf && RESOLVED.has(item.kind)) item = unresolvedItem(item, "duplicate", `Same question as field ${fc.duplicateOf} in this section: answer it yourself`);
      items.push(item);
      continue;
    }

    // 2b. Knowledge base (owner corrections, verified and cached AI mappings).
    const hit = knowledge.lookup(fc);
    if (hit?.kind === "rejected") { items.push(unresolvedItem(item, "owner_rejected", "You marked this question as one ProRez should not map: answer it yourself")); continue; }
    if (hit?.kind === "mapped" && (hit.source === "owner" || !guardBlocks(fc, hit.intent))) {
      const r = resolveField(d, facts, bank, c2, { intent: hit.intent, stage: "knowledge", confidence: hit.confidence, mappingKey: fc.mappingKey });
      items.push(r);
      continue;
    }

    // 2c. Semantic matcher (offline).
    const sem = semanticIdentify(fc);
    if (sem.decision === "accept") {
      items.push(resolveField(d, facts, bank, c2, { intent: sem.intent, stage: "semantic", confidence: sem.confidence, mappingKey: fc.mappingKey }));
      continue;
    }
    if (sem.decision === "reject" && sem.exception !== "unfamiliar") { items.push(unresolvedItem(item, sem.exception, sem.reason)); continue; }
    const index = items.push(sem.decision === "candidate"
      ? unresolvedItem(item, "low_confidence", `Unfamiliar wording (closest: ${sem.candidates.map((c) => c.intent).join(", ")}; confidence ${sem.confidence.toFixed(2)}): answer it yourself`)
      : item) - 1;
    if (hit?.kind === "none_cached") continue;
    if (identificationBlocked(fc) || fc.d.label.length > 200 || !["text", "choice"].includes(fc.controlClass)) continue;
    forAi.push({ index, fc, priority: (d.required ? 2 : 0) + (sem.decision === "candidate" ? 1 : 0) });
  }

  // 2d. One batched AI call for what is still unfamiliar (only if enabled and only ids with a verified value).
  if (opts.ai && forAi.length) {
    const allowed = groundedIds(facts, bank, ctx);
    const batch = forAi.sort((a, b) => b.priority - a.priority).slice(0, opts.aiMaxFields ?? AI_MAX_FIELDS);
    if (allowed.size && batch.length) {
      stats.aiCalls = 1;
      stats.aiFieldsSent = batch.length;
      const allowedList = CANONICAL_FIELDS.filter((c) => allowed.has(c.id)).map((c) => ({ id: c.id, description: c.description }));
      const r = await opts.ai.identify(batch.map((b) => toQuery(b.fc)), allowedList).catch((e: unknown) => ({ ok: false as const, error: String(e), usage: null }));
      stats.aiUsage = r.usage;
      if (!r.ok) stats.aiError = r.error.slice(0, 200);
      else {
        const verdicts = validateAiResults(r.results, new Set(batch.map((b) => b.fc.d.id)), new Set(allowed));
        for (const b of batch) {
          const v = verdicts.get(b.fc.d.id);
          if (v === undefined) continue;
          if (v === null) { proposedMappings.push(mappingFromContext(b.fc, null, "proposed", "ai", 1, ctx.now)); continue; }
          if (v.confidence < AI_ACCEPT || guardBlocks(b.fc, v.intent)) continue;
          const resolved = resolveField(b.fc.d, facts, bank, c2, { intent: v.intent, stage: "ai", confidence: v.confidence, mappingKey: b.fc.mappingKey });
          if (!RESOLVED.has(resolved.kind)) continue;
          items[b.index] = resolved;
          stats.aiAccepted++;
          proposedMappings.push(mappingFromContext(b.fc, v.intent, "proposed", "ai", v.confidence, ctx.now));
        }
      }
    }
  }

  const plan = finalizePlan(sessionId, items);
  for (const it of plan.items) {
    if (it.kind === "fill" || it.kind === "existing") stats.filledBy[it.resolution?.stage ?? "deterministic"]++;
    if (it.exception) stats.exceptions[it.exception] = (stats.exceptions[it.exception] ?? 0) + 1;
  }
  return { plan, proposedMappings, stats };
}

/** Fills whose field meaning was inferred (AI, knowledge base or semantic matcher) rather than matched by a rule. */
export function inferredFills(plan: FillPlan): PlanItem[] {
  return plan.items.filter((i) => i.kind === "fill" && i.resolution && i.resolution.stage !== "deterministic");
}
