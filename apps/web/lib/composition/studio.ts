/**
 * M15G Studio integration: feature-flagged composed fresh generation for the worker.
 *
 *   PROREZ_INTEL_COMPOSER = "m14" (default; M14B independent generation)
 *                         | "m15"        (candidate writer: one batched call, + ≤1 repair)
 *                         | "m15-master" (verified master sentences only; 0 writer calls)
 *
 * Output is mapped onto the M14B FreshGenerationResult shape so persistence, versioning,
 * automatic review scheduling and the UI keep working unchanged; the composition diagnostics
 * travel alongside as `composition`.
 */
import type { PrismaClient } from "../generated/prisma/client";
import type { AtsContext } from "../intelligence/ats-context";
import { INTEL_SCHEMA_VERSION, pageFillFromEnv, fillStatus, type ModelChoice, type QualityMode } from "../intelligence/config";
import { providerTag } from "../intelligence/cache";
import type { FreshGenerationResult, GenerationInputsMeta } from "../intelligence/fresh-generation";
import { interpretJob } from "../intelligence/job";
import { layoutSummary, toIntelUsage, type MakeProvider } from "../intelligence/pipeline";
import type { RetentionSummary } from "../intelligence/pipeline";
import type { LedgerEntry } from "../intelligence/plan";
import { contentHash } from "../studio/content";
import { formatKey, toFormat, type Layout } from "../studio/format";
import { inspectLayout } from "../studio/layout-tools";
import type { Evidence } from "../studio/master";
import type { PdfRenderer } from "../studio/pdf";
import type { JobContext } from "../studio/proposals";
import type { Usage } from "../studio/providers";
import { runComposition, type BankStore, type CompositionDiagnostics } from "./pipeline";
import { COMPOSITION_VERSION, type CandidateBank } from "./types";
import { WRITER_PROMPT_VERSION } from "./writer";

export type ComposerMode = "m14" | "m15" | "m15-master";
export function composerFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): ComposerMode {
  const v = (env.PROREZ_INTEL_COMPOSER ?? "").trim().toLowerCase();
  return v === "m15" ? "m15" : v === "m15-master" ? "m15-master" : "m14";
}

/** Candidate banks cached per owner in document_checks (kind "alignment", provider intel:bank:<key>). */
export function dbBankStore(db: Pick<PrismaClient, "documentCheck">, i: { userId: string; applicationId: string; jobId: string; jobHash: string }): BankStore {
  return {
    async get(key) {
      const row = await db.documentCheck.findFirst({ where: { userId: i.userId, kind: "alignment", provider: providerTag("bank", key), schemaVersion: INTEL_SCHEMA_VERSION }, select: { result: true } });
      return (row?.result as unknown as CandidateBank) ?? null;
    },
    async put(key, bank) {
      const where = { artifactId: `job:${i.jobId}`, kind: "alignment" as const, provider: providerTag("bank", key), jobDescriptionHash: i.jobHash, schemaVersion: INTEL_SCHEMA_VERSION };
      await db.documentCheck.upsert({ where: { artifactId_kind_provider_jobDescriptionHash_schemaVersion: where }, create: { ...where, userId: i.userId, applicationId: i.applicationId, artifactKind: "resume", result: bank as unknown as object }, update: {} });
    },
  };
}

export type ComposedFresh = FreshGenerationResult & { composition: CompositionDiagnostics };

export async function runComposedFresh(input: {
  composer: Exclude<ComposerMode, "m14">;
  evidence: Evidence; job: JobContext; mode: QualityMode; choice: ModelChoice; makeProvider: MakeProvider;
  template: Layout; pageLimit: 1 | 2; atsContext: AtsContext | null; renderer: (() => Promise<PdfRenderer>) | null;
  bankStore?: BankStore | null; signal?: AbortSignal; pseudonyms?: readonly (readonly [string, string])[]; record?: (u: Usage) => Promise<void>;
}): Promise<ComposedFresh | { ok: false; error: string; cancelled?: boolean }> {
  const t0 = Date.now();
  const fillCfg = pageFillFromEnv();
  const fill = { min: Math.max(0.85, fillCfg.min), max: fillCfg.max };
  const writer = input.composer === "m15";
  const r = await runComposition({
    evidence: input.evidence, job: input.job, layout: input.template, pageLimit: input.pageLimit, atsContext: input.atsContext,
    bankSource: writer ? "ai" : "master", provider: writer ? input.makeProvider(input.choice) : undefined,
    providerMeta: writer ? { provider: input.choice.provider, model: input.choice.model, effort: input.choice.effort } : undefined,
    renderer: input.renderer, fill, bankStore: input.bankStore, signal: input.signal, pseudonyms: input.choice.provider === "auto" ? input.pseudonyms : undefined, record: input.record,
  });
  if (!r.ok) return { ok: false, error: r.error, cancelled: r.cancelled };
  const d = r.diagnostics;
  const interp = interpretJob(input.job);
  const pages = r.rendered?.pages ?? r.pages.final;
  const fs = fillStatus(pages, r.pages.fill, input.pageLimit, fill);
  const inspection = inspectLayout(r.content, input.template, { dom: r.rendered?.dom ?? null, pdf: r.rendered?.layout ?? null, pages: r.rendered ? r.rendered.pages : null }, fill.min);
  const reqText = new Map(r.matrix.requirements.map((x) => [x.id, x]));
  const gaps = d.objective.perRequirement.filter((x) => x.status === "gap" && ["essential", "preferred"].includes(reqText.get(x.id)?.category ?? "")).slice(0, 15)
    .map((x) => ({ requirement: reqText.get(x.id)!.description.slice(0, 200), importance: reqText.get(x.id)!.category === "essential" ? "required" as const : "preferred" as const, note: x.discoverable ? "Named in skills or a technology line, but no selected accomplishment demonstrates it." : "No selected accomplishment demonstrates this requirement." }));
  const selected = new Set(r.content.entries.flatMap((e) => e.bullets.flatMap((b) => b.sourceIds)));
  const ledger: LedgerEntry[] = [
    ...[...selected].map((id) => ({ id, alias: null, experience: "", text: "", planned: true, status: "included" as const, hasMetric: false, relevance: 1 })),
    ...d.omitted.map((o) => ({ id: o.id, alias: null, experience: "", text: o.text.slice(0, 160), planned: false, status: /space/.test(o.reason) ? "omitted_space" as const : "omitted_relevance" as const, hasMetric: /\d/.test(o.text), relevance: 0 })),
  ];
  const counts = { included: 0, omitted_relevance: 0, omitted_space: 0, lost_in_revision: 0, lost_in_rendering: 0, not_planned_included: 0, planned: selected.size, inventory: ledger.length } as RetentionSummary["counts"];
  for (const e of ledger) counts[e.status]++;
  const stats = { pages, fill: fs.fill, fillBasis: r.rendered?.layout ? "measured" as const : "estimated" as const, fillStatus: fs.status, freeLines: r.rendered?.layout?.freeLines ?? null, bullets: r.content.entries.reduce((s, e) => s + e.bullets.length, 0), blocking: r.blockingIssues.length, ats: 0 };
  const inputs: GenerationInputsMeta = {
    jobHash: input.job.hash, evidenceHash: input.evidence.hash, formatKey: formatKey(toFormat(input.template)), pageLimit: input.pageLimit, mode: input.mode, model: input.choice,
    promptVersion: writer ? WRITER_PROMPT_VERSION : `${COMPOSITION_VERSION}-master`, atsContextKey: input.atsContext?.key ?? null, instructionHash: null, generatedAt: new Date().toISOString(),
  };
  const usage = toIntelUsage(r.usages, input.choice, input.mode, t0);
  return {
    ok: true, content: r.content,
    strategy: {
      roleFocus: `Composed for ${input.job.title}: ${d.selected.entries.map((e) => `${e.title} (${e.bullets})`).join(", ")}`.slice(0, 500),
      lead: d.selected.candidateIds.slice(0, 10),
      excluded: d.omitted.filter((o) => !/below retrieval bound/.test(o.reason)).slice(0, 15).map((o) => ({ entry: o.id.slice(0, 12), why: o.reason.slice(0, 240) })),
      spacePlan: d.status.explanation.slice(0, 500),
      risks: d.bank.questions.slice(0, 6).map((q) => q.question.slice(0, 240)),
    },
    gaps, dropped: [], warnings: d.layout.measurementError ? [`Measurement: ${d.layout.measurementError}`] : [],
    blockingIssues: r.blockingIssues, extractionChecks: r.checks,
    pages: { initial: pages, final: pages, target: input.pageLimit, basis: r.pages.basis, condensed: false, unresolved: pages > input.pageLimit ? `Still ${pages} pages against a ${input.pageLimit}-page target.` : null, fill: fs.fill, fillBasis: stats.fillBasis, fillStatus: fs.status },
    correction: { kind: null, status: "not_needed", reasons: ["layout optimized deterministically (no corrective model call)"], before: stats, after: null },
    layout: layoutSummary(inspection),
    retention: { counts, strongDropped: d.omitted.filter((o) => /space/.test(o.reason) && /\d/.test(o.text)).map((o) => o.id).slice(0, 10), entries: ledger.slice(0, 60), capacityLines: 0, contextual: !!input.atsContext },
    inputs, usage, model: input.choice, promptVersion: inputs.promptVersion,
    interpretation: { roleFamily: interp.roleFamily, seniority: interp.seniority, hash: interp.hash },
    evidence: { included: d.selected.entries.length, omitted: d.omitted.length }, repairs: Math.max(0, r.usages.length - 1),
    composition: d,
  };
}

export const composedContentHash = (c: { content: unknown }) => contentHash(c.content);
