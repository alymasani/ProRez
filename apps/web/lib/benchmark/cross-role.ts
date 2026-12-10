/**
 * Cross-role architecture validation (M17, owner decision 2026-12-09): three generation architectures on three real postings,
 * one shared evidence snapshot and eligibility policy, one model, one template. Architectures keep their native selection:
 *
 *   v1    Direct V1   `runFreshGeneration` with the original writing instructions (resume-fresh v1), whole eligible record.
 *   v2    Direct V2.1 `runFreshGeneration` with the revised instructions (resume-fresh-v2.1), whole eligible record.
 *   lean  M15 Lean    contextual ATS interpretation call (`runAtsContext`), then `runComposition`: corrected requirement matching,
 *                     native retrieval filter, lean writer contract, candidate bank, POLICY_V3 composition, no repair.
 *
 * Every provider call goes through `journaledStep`: a journaled request is answered from disk (0 calls), so a completed arm is
 * recovered without another call and a resumed run only sends what is missing. Each arm writes only its own folder; a failure
 * is recorded beside a completed result, never over it. The harness never ranks, selects or allocates evidence itself.
 */
import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { atsContextSchema, runAtsContext, type AtsContext } from "../intelligence/ats-context";
import type { ModelChoice, PageFillConfig } from "../intelligence/config";
import { freshResumeOutputSchema, runFreshGeneration } from "../intelligence/fresh-generation";
import { renderAndMeasure } from "../intelligence/pipeline";
import { runComposition } from "../composition/pipeline";
import { POLICY_V3 } from "../composition/scoring";
import type { CandidateBank } from "../composition/types";
import { writerContractSpec, writerLeanOutputSchema } from "../composition/writer";
import { contentHash, resumeText, type ResumeContent } from "../studio/content";
import { blocking, guardResume, type GuardIssue } from "../studio/facts";
import type { Layout } from "../studio/format";
import type { Evidence } from "../studio/master";
import type { PdfRenderer } from "../studio/pdf";
import type { JobContext } from "../studio/proposals";
import type { GenerateRequest, GenerateResult, StudioProvider, Usage } from "../studio/providers";
import { codexInputTokens, journaledStep, packetLeaks, requestHash, ResponseJournal, seededOrder, writeAtomic } from "./m16j";

export const CROSS_ARMS = ["v1", "v2", "lean"] as const;
export type CrossArm = (typeof CROSS_ARMS)[number];
export type CrossKind = "generate" | "ats_context" | "writer";
export interface CrossStep { id: string; posting: string; arm: CrossArm; kind: CrossKind }
export const ARM_NAMES: Record<CrossArm, string> = { v1: "Direct V1 (resume-fresh v1)", v2: "Direct V2.1 (resume-fresh-v2.1)", lean: "M15 Lean (contextual ATS + lean writer, POLICY_V3)" };

/** Step ids, posting-major: v1, v2, then M15's two calls. */
export function crossSteps(postings: readonly string[], arms: readonly CrossArm[] = CROSS_ARMS): CrossStep[] {
  return postings.flatMap((posting) => arms.flatMap((arm): CrossStep[] => arm === "lean"
    ? [{ id: `${posting}:lean-ats`, posting, arm, kind: "ats_context" }, { id: `${posting}:lean-writer`, posting, arm, kind: "writer" }]
    : [{ id: `${posting}:${arm}`, posting, arm, kind: "generate" }]));
}

export interface CrossEnv {
  /** Eligible evidence after the shared policy (`applyEligibility`): the ONE snapshot every architecture receives. */
  evidence: Evidence;
  userId: string;
  layout: Layout;
  now: Date;
  choice: ModelChoice;
  id: { provider: string; model: string; effort: string | null };
  /** Direct page-fill settings (corrective passes 0 in the experiment). */
  fill: PageFillConfig;
}
export const directSwitches = (arm: "v1" | "v2") => ({ allEvidence: true, plan: false, relevanceLabels: false, prompt: arm });
const LEAN_CONTRACT = "lean" as const;

// ---------------------------------------------------------------------------------------------------------------------------
// Request capture (0 calls)
// ---------------------------------------------------------------------------------------------------------------------------
export interface CapturedRequest { system: string; prompt: string; chars: number; est: number; hash: string; units: number }
export function capturing(id: CrossEnv["id"], onReq: (r: CapturedRequest) => void): StudioProvider {
  return {
    name: id.provider as StudioProvider["name"], model: id.model,
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const chars = req.system.length + req.prompt.length;
      onReq({ system: req.system, prompt: req.prompt, chars, est: codexInputTokens(chars), hash: requestHash(req as GenerateRequest<unknown>, id), units: (req.prompt.match(/^\s*(?:A\d+:|<unit id=")/gm) ?? []).length });
      return { ok: false, error: "dry run: no model call was made", usage: { provider: id.provider as Usage["provider"], model: id.model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "not sent" } };
    },
  };
}
const must = (r: CapturedRequest | null, what: string): CapturedRequest => { if (!r) throw new Error(`no ${what} request was produced`); return r; };

export async function captureDirect(env: CrossEnv, job: JobContext, arm: "v1" | "v2"): Promise<CapturedRequest> {
  let got: CapturedRequest | null = null;
  const p = capturing(env.id, (r) => { got = r; });
  await runFreshGeneration({ evidence: env.evidence, job, mode: "professional", choice: env.choice, makeProvider: () => p, template: env.layout, pageLimit: 1, renderer: null, fill: env.fill, atsContext: null, direct: directSwitches(arm) });
  return must(got, `${arm} generation`);
}
export async function captureAts(env: CrossEnv, job: JobContext): Promise<CapturedRequest> {
  let got: CapturedRequest | null = null;
  await runAtsContext({ provider: capturing(env.id, (r) => { got = r; }), choice: env.choice, userId: env.userId, evidence: env.evidence, job, now: env.now });
  return must(got, "ATS interpretation");
}
/** The writer request depends on the interpretation; with `context: null` this is the size floor used for the plan bound. */
export async function captureLeanWriter(env: CrossEnv, job: JobContext, context: AtsContext | null): Promise<CapturedRequest> {
  let got: CapturedRequest | null = null;
  await runComposition({ evidence: env.evidence, job, layout: env.layout, pageLimit: 1, atsContext: context, bankSource: "ai", repair: false, writerContract: LEAN_CONTRACT, policy: POLICY_V3, provider: capturing(env.id, (r) => { got = r; }), providerMeta: env.id, renderer: null, bankStore: null, now: env.now });
  return must(got, "lean writer");
}
/** Upper bound for the writer request: floor + a full interpretation (≤30 requirement lines) + relation tags on every unit. */
export const WRITER_CONTEXT_ALLOWANCE = { perRequirementChars: 280, maxRequirements: 30, perUnitChars: 52 } as const;
export function leanWriterBound(floor: CapturedRequest): { chars: number; est: number } {
  const a = WRITER_CONTEXT_ALLOWANCE;
  const chars = floor.chars + a.perRequirementChars * a.maxRequirements + a.perUnitChars * floor.units;
  return { chars, est: codexInputTokens(chars) };
}

/** Refuses (sends nothing) a request whose estimated input exceeds the step's per-call cap. */
export function cappedStep(inner: StudioProvider, step: string, capInput: number, refusals: string[]): StudioProvider {
  return {
    name: inner.name, model: inner.model,
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const est = codexInputTokens(req.system.length + req.prompt.length);
      if (est > capInput) {
        const why = `"${step}" estimated input ${est} exceeds its per-call cap ${capInput}; not sent`;
        refusals.push(why);
        return { ok: false, error: why, usage: { provider: inner.name, model: inner.model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "not sent" } };
      }
      return inner.generate(req);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------------------------------------------------------
export interface SelectionInventory {
  /** Accomplishment units in the shared eligible snapshot (education lines excluded). */
  available: string[];
  /** Units the architecture's request contained (Direct: all; M15: its retrieval filter's output). */
  retrieved: string[];
  /** Units its own filter left out, with reasons (M15 only; Direct sends everything). */
  filtered: { id: string; reasons: string[] }[];
  /** Units cited by the final document's bullets. */
  selected: string[];
}
export interface ArmRecord {
  posting: string; arm: CrossArm; ok: boolean; error: string | null;
  ms: number; steps: string[]; replayed: string[];
  usage: { inputTokens: number; outputTokens: number; reasoningTokens: number; calls: number; latencyMs: number }[];
  pages: number | null; blocking: string[]; evidenceHash: string; selection: SelectionInventory | null;
  /** written: first result; unchanged: a replay reproduced the stored document; differs: kept beside it, not over it. */
  document?: "written" | "unchanged" | "differs";
}

const isRecord = (x: { kind: string }) => ["education", "certification", "training"].includes(x.kind);
export const availableUnits = (e: Evidence) => e.experiences.filter((x) => !isRecord(x)).flatMap((x) => x.accomplishments.map((a) => a.id));
const citedUnits = (c: ResumeContent, available: Set<string>) => [...new Set(c.entries.flatMap((e) => e.bullets.flatMap((b) => b.sourceIds)))].filter((id) => available.has(id));

/** Deterministic fit for Direct output: while over one page, drop the last bullet of the last displayed entry (never rewrite). */
export async function fitOnePage(content: ResumeContent, layout: Layout, renderer: PdfRenderer, company: string) {
  const dropped: string[] = [];
  let c = content;
  for (let k = 0; k < 8; k++) {
    const r = await renderAndMeasure(c, layout, renderer, company);
    if (r.pages <= 1) return { content: c, dropped, pages: r.pages };
    const entries = c.entries.filter((e) => e.section !== "education" && e.bullets.length);
    const last = entries[entries.length - 1];
    if (!last) break;
    dropped.push(last.bullets[last.bullets.length - 1].text);
    c = { ...c, entries: c.entries.map((e) => (e === last ? { ...e, bullets: e.bullets.slice(0, -1) } : e)).filter((e) => e.section === "education" || e.bullets.length) };
  }
  return { content: c, dropped, pages: (await renderAndMeasure(c, layout, renderer, company)).pages };
}

export interface RunCrossOptions {
  env: CrossEnv;
  postings: Readonly<Record<string, JobContext>>;
  arms?: readonly CrossArm[];
  dir: string;
  /** Live provider for a step (already wrapped by the ledger guard), or null for offline replay (nothing is ever sent). */
  live: ((step: CrossStep) => StudioProvider) | null;
  /** Per-call input caps by step id. */
  caps: Readonly<Record<string, number>>;
  renderer: PdfRenderer | null;
  renderPdf?: (c: ResumeContent, company: string) => Promise<Uint8Array>;
  session: string;
}

/** Runs every arm of every posting. One arm's failure (or crash) never stops, alters or overwrites another arm. */
export async function runCross(o: RunCrossOptions): Promise<{ records: ArmRecord[]; refusals: string[]; replays: string[] }> {
  const journal = new ResponseJournal(path.join(o.dir, "responses"));
  const refusals: string[] = [], replays: string[] = [], records: ArmRecord[] = [];
  const steps = crossSteps(Object.keys(o.postings), o.arms ?? CROSS_ARMS);
  const provider = (s: CrossStep) => journaledStep(o.live ? cappedStep(o.live(s), s.id, o.caps[s.id] ?? Infinity, refusals) : null, journal, s.id, o.env.id, (e) => replays.push(`${s.id}@${e.receivedAt}`));
  const avail = availableUnits(o.env.evidence);
  for (const posting of Object.keys(o.postings)) {
    const job = o.postings[posting];
    for (const arm of o.arms ?? CROSS_ARMS) {
      const mine = steps.filter((s) => s.posting === posting && s.arm === arm);
      const before = replays.length;
      const t0 = Date.now();
      let rec: ArmRecord;
      try {
        rec = arm === "lean" ? await runLean(o, posting, job, mine, provider, avail) : await runDirect(o, posting, job, arm, mine[0], provider, avail);
      } catch (e) {
        rec = { posting, arm, ok: false, error: `crashed: ${e instanceof Error ? e.message.slice(0, 400) : String(e)}`, ms: Date.now() - t0, steps: mine.map((s) => s.id), replayed: [], usage: [], pages: null, blocking: [], evidenceHash: contentHash(o.env.evidence), selection: null };
      }
      rec.replayed = replays.slice(before);
      persistRecord(o.dir, rec, o.session);
      records.push(rec);
    }
  }
  return { records, refusals, replays };
}

const armDir = (dir: string, posting: string, arm: CrossArm) => path.join(dir, posting, arm);
/** A successful record replaces the arm's status; a failure never replaces a completed status (it is kept beside it). */
function persistRecord(dir: string, rec: ArmRecord, session: string) {
  const d = armDir(dir, rec.posting, rec.arm);
  const statusFile = path.join(d, "status.json");
  const prior = existsSync(statusFile) ? (JSON.parse(readFileSync(statusFile, "utf8")) as ArmRecord) : null;
  // The first completed record (with its measured usage and latency) is kept; replays add only a session file.
  if (!prior?.ok) writeAtomic(statusFile, JSON.stringify(rec, null, 1));
  else if (rec.ok) writeAtomic(path.join(d, `replay-${session}.json`), JSON.stringify(rec, null, 1));
  if (!rec.ok) writeAtomic(path.join(d, `error-${session}.json`), JSON.stringify(rec, null, 1));
}
/** Document identity without the random bullet ids a replay regenerates. */
export const stableContentHash = (c: ResumeContent) => contentHash({ ...c, entries: c.entries.map((e) => ({ ...e, bullets: e.bullets.map((b, i) => ({ ...b, id: String(i) })) })) });
/**
 * Writes an arm's document files only when the arm succeeded. A completed arm is write-once: a replay that reproduces the
 * same document (bullet ids aside) leaves every file untouched; a different document is kept beside it under `replay-<session>/`.
 */
async function persistDocument(o: RunCrossOptions, posting: string, arm: CrossArm, content: ResumeContent, company: string, extra: Record<string, unknown>) {
  let d = armDir(o.dir, posting, arm);
  const existing = path.join(d, "content.json");
  if (existsSync(existing)) {
    if (stableContentHash(JSON.parse(readFileSync(existing, "utf8")) as ResumeContent) === stableContentHash(content)) return "unchanged" as const;
    d = path.join(d, `replay-${o.session}`);
  }
  writeAtomic(path.join(d, "content.json"), JSON.stringify(content, null, 1));
  writeAtomic(path.join(d, "resume.md"), resumeText(content));
  for (const [k, v] of Object.entries(extra)) writeAtomic(path.join(d, `${k}.json`), JSON.stringify(v, null, 1));
  if (o.renderPdf) writeAtomic(path.join(d, "resume.pdf"), await o.renderPdf(content, company));
  return d === armDir(o.dir, posting, arm) ? ("written" as const) : ("differs" as const);
}
const usageOf = (u: { inputTokens: number; outputTokens: number; reasoningTokens?: number | null; latencyMs?: number | null; durationMs?: number; calls?: number }) => ({ inputTokens: u.inputTokens, outputTokens: u.outputTokens, reasoningTokens: u.reasoningTokens ?? 0, calls: u.calls ?? (u.inputTokens > 0 ? 1 : 0), latencyMs: u.latencyMs ?? u.durationMs ?? 0 });
const guardMessages = (g: GuardIssue[]) => blocking(g).map((x) => `${x.kind}: ${x.message.slice(0, 160)}`);

async function runDirect(o: RunCrossOptions, posting: string, job: JobContext, arm: "v1" | "v2", step: CrossStep, provider: (s: CrossStep) => StudioProvider, avail: string[]): Promise<ArmRecord> {
  const t0 = Date.now();
  const p = provider(step);
  const renderer = o.renderer ? async (): Promise<PdfRenderer> => ({ render: (h) => o.renderer!.render(h), measure: (h) => o.renderer!.measure!(h), close: async () => undefined }) : null;
  const g = await runFreshGeneration({ evidence: o.env.evidence, job, mode: "professional", choice: o.env.choice, makeProvider: () => p, template: o.env.layout, pageLimit: 1, renderer, fill: o.env.fill, atsContext: null, direct: directSwitches(arm) });
  const base = { posting, arm, steps: [step.id], replayed: [], evidenceHash: contentHash(o.env.evidence) };
  if (!g.ok) return { ...base, ok: false, error: g.error, ms: Date.now() - t0, usage: g.usage ? [usageOf(g.usage)] : [], pages: null, blocking: [], selection: null };
  const f = o.renderer ? await fitOnePage(g.content, o.env.layout, o.renderer, job.company) : { content: g.content, dropped: [] as string[], pages: g.pages.final };
  const guard = guardResume(f.content, o.env.evidence);
  const availSet = new Set(avail);
  const selection: SelectionInventory = { available: avail, retrieved: avail, filtered: [], selected: citedUnits(f.content, availSet) };
  const document = await persistDocument(o, posting, arm, f.content, job.company, { result: { usage: g.usage, pages: g.pages, fit: { dropped: f.dropped, pages: f.pages }, strategy: g.strategy, gaps: g.gaps, dropped: g.dropped, warnings: g.warnings, evidence: g.evidence, promptVersion: g.promptVersion }, guard: { blocking: blocking(guard), all: guard }, selection });
  return { ...base, ok: true, error: null, ms: Date.now() - t0, usage: [usageOf(g.usage)], pages: f.pages, blocking: guardMessages(guard), selection, document };
}

async function runLean(o: RunCrossOptions, posting: string, job: JobContext, mine: CrossStep[], provider: (s: CrossStep) => StudioProvider, avail: string[]): Promise<ArmRecord> {
  const t0 = Date.now();
  const [atsStep, writerStep] = mine;
  const base = { posting, arm: "lean" as const, steps: mine.map((s) => s.id), replayed: [], evidenceHash: contentHash(o.env.evidence) };
  const ats = await runAtsContext({ provider: provider(atsStep), choice: o.env.choice, userId: o.env.userId, evidence: o.env.evidence, job, now: o.env.now });
  if (!ats.ok) return { ...base, ok: false, error: `ATS interpretation: ${ats.error}`, ms: Date.now() - t0, usage: ats.usage ? [usageOf(ats.usage)] : [], pages: null, blocking: [], selection: null };
  writeAtomic(path.join(armDir(o.dir, posting, "lean"), "ats-context.json"), JSON.stringify(ats.context, null, 1));
  const banks = new Map<string, CandidateBank>();
  const store = { get: async (k: string) => banks.get(k) ?? null, put: async (k: string, b: CandidateBank) => { banks.set(k, b); } };
  const renderer = o.renderer ? async (): Promise<PdfRenderer> => ({ render: (h) => o.renderer!.render(h), measure: (h) => o.renderer!.measure!(h), close: async () => undefined }) : null;
  const w = await runComposition({ evidence: o.env.evidence, job, layout: o.env.layout, pageLimit: 1, atsContext: ats.context, bankSource: "ai", repair: false, writerContract: LEAN_CONTRACT, policy: POLICY_V3, provider: provider(writerStep), providerMeta: o.env.id, renderer, ...(renderer ? {} : { estimateOnly: true }), bankStore: store, now: o.env.now });
  const usage = [usageOf(ats.usage), ...(w.usages ?? []).map(usageOf)];
  if (!w.ok) return { ...base, ok: false, error: `composition: ${w.error}`, ms: Date.now() - t0, usage, pages: null, blocking: [], selection: null };
  const availSet = new Set(avail);
  const trace = w.diagnostics.retrieval.trace;
  const selection: SelectionInventory = {
    available: avail,
    retrieved: trace.filter((t) => t.decision === "selected").map((t) => t.id),
    filtered: trace.filter((t) => t.decision === "excluded").map((t) => ({ id: t.id, reasons: t.reasons })),
    selected: citedUnits(w.content, availSet),
  };
  const chosen = new Set(w.diagnostics.selected.candidateIds);
  const cand = (x: CandidateBank["candidates"][number]) => ({ id: x.id, origin: x.provenance.origin, variant: x.variant, sources: x.sourceEvidenceIds, ratings: x.intrinsicQuality.ratings, text: x.text });
  const document = await persistDocument(o, posting, "lean", w.content, job.company, {
    result: { usage, pages: w.pages, status: w.diagnostics.status, timings: w.diagnostics.timings, bank: w.diagnostics.bank, policy: POLICY_V3.version, contract: writerContractSpec(LEAN_CONTRACT).version },
    guard: { blocking: w.blockingIssues, all: w.guard, checks: w.checks },
    selection,
    bank: { selected: w.bank.candidates.filter((x) => chosen.has(x.id)).map(cand), notSelected: w.bank.candidates.filter((x) => !chosen.has(x.id)).map(cand), rejected: w.bank.rejected },
    diagnostics: w.diagnostics,
  });
  return { ...base, ok: true, error: null, ms: Date.now() - t0, usage, pages: w.pages.final, blocking: guardMessages(w.guard), selection, document };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Blind packets (0 calls)
// ---------------------------------------------------------------------------------------------------------------------------
export const REVIEW_CRITERIA = [
  "Writing quality", "Technical depth", "Engineering credibility", "Direct and transferable job relevance", "Accomplishment selection",
  "Experience allocation", "Project selection", "Skills selection", "Page utilization", "Factual integrity (anything overstated or unsupported?)",
] as const;
export function crossReviewForm(posting: string, codes: readonly string[]): string {
  const head = `| | ${codes.join(" | ")} |\n|---|${codes.map(() => "---").join("|")}|`;
  const rows = REVIEW_CRITERIA.map((c) => `| ${c} | ${codes.map(() => "").join(" | ")} |`).join("\n");
  return [
    `# Blind review: ${posting}`, "",
    "Read the job description (`JOB.md`) first, then every résumé in full. Rate each criterion 1 (poor) to 5 (excellent) for this posting.",
    "Judge the documents themselves: bullet length, metric counts and keyword scores are not substitutes for your judgment.",
    "Do not open the key (kept outside this folder) until the ranking below is written down.", "",
    "## Ratings (1–5)", "", head, rows, "",
    "## Ranking (best first)", "", "1. ______  2. ______  3. ______", "",
    "Which résumé would you send for this job, and why? ______", "",
    "Quote any claim that is unsupported, overstated or wrongly attributed: ______", "",
  ].join("\n");
}
export const jobMarkdown = (job: JobContext) => [
  `# ${job.title} — ${job.company}`, "", job.locations ? `Location: ${job.locations}` : "", job.postingUrl ? `Posting: ${job.postingUrl}` : "", "",
  job.description, "",
  ...(job.responsibilities?.length ? ["## Responsibilities", ...job.responsibilities.map((r) => `- ${r}`), ""] : []),
  ...(job.qualifications.length ? ["## Qualifications", ...job.qualifications.map((q) => `- ${q}`), ""] : []),
].filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n");

export interface PacketDoc { arm: CrossArm; content: ResumeContent }
/**
 * One folder per posting: JOB.md, the résumés under random codes (seed recorded only in the key), REVIEW_FORM.md. The key,
 * architecture names, metrics, tokens and latency are written OUTSIDE the packet folder (`<out>/sealed`). A packet whose
 * text leaks run vocabulary or tokens is withheld (listed in the key), never shipped.
 */
export async function writeCrossPackets(input: { out: string; posting: string; job: JobContext; docs: readonly PacketDoc[]; seed: string; sourceText: string; runTokens: readonly string[]; renderPdf?: (c: ResumeContent) => Promise<Uint8Array> }) {
  const folder = path.join(input.out, "blind", input.posting);
  const order = seededOrder(input.docs, input.seed);
  const key: Record<string, string> = {}, withheld: Record<string, string[]> = {}, written: string[] = [];
  writeAtomic(path.join(folder, "JOB.md"), jobMarkdown(input.job));
  for (const [n, d] of order.entries()) {
    const code = `Resume-${"KLM"[n] ?? String(n + 1)}`;
    key[code] = ARM_NAMES[d.arm];
    const text = resumeText(d.content);
    const leaks = packetLeaks(text, { sourceText: input.sourceText, runTokens: input.runTokens });
    if (leaks.length) { withheld[code] = leaks; continue; }
    writeAtomic(path.join(folder, `${code}.md`), text);
    if (input.renderPdf) writeAtomic(path.join(folder, `${code}.pdf`), await input.renderPdf(d.content));
    written.push(code);
  }
  writeAtomic(path.join(folder, "REVIEW_FORM.md"), crossReviewForm(`${input.job.company} — ${input.job.title}`, written));
  writeAtomic(path.join(input.out, "sealed", `${input.posting}-key.json`), JSON.stringify({ NOTE: "Open only after both reviewers have ranked this posting.", seed: input.seed, key, withheld }, null, 1));
  return { key, written, withheld, folder };
}

// ---------------------------------------------------------------------------------------------------------------------------
// Scripted provider (0 calls)
// ---------------------------------------------------------------------------------------------------------------------------
/**
 * Offline stand-in for the model (tests and `rehearse`): answers each request kind from its own prompt with verbatim evidence,
 * team-framing team entries. `ownership: true` claims sole ownership of team work; `fail` simulates a transport failure.
 */
export function scriptedProvider(o: { ownership?: boolean; fail?: (kind: string) => boolean } = {}) {
  const calls: string[] = [];
  const provider: StudioProvider = {
    name: "codex", model: "gpt-6.2-sol",
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const kind = req.schema === (freshResumeOutputSchema as unknown) ? "generate" : req.schema === (atsContextSchema as unknown) ? "ats" : req.schema === (writerLeanOutputSchema as unknown) ? "writer" : "other";
      calls.push(kind);
      const usage = { provider: "codex" as const, model: "gpt-6.2-sol", inputTokens: 1000, outputTokens: 300, costUsd: 0, costNote: "scripted" };
      if (o.fail?.(kind)) return { ok: false, error: "transport failure (scripted)", usage, raw: null };
      const claim = (text: string, team: boolean) => (team ? (o.ownership ? `Led and single-handedly ${text.charAt(0).toLowerCase()}${text.slice(1)}` : `With a capstone team, ${text.charAt(0).toLowerCase()}${text.slice(1)}`) : text);
      let value: unknown;
      if (kind === "generate") {
        const entries: { alias: string; team: boolean; accs: [string, string][] }[] = [];
        for (const line of req.prompt.split("\n")) {
          const e = line.match(/^(E\d+) \| (project|experience|employment|job|volunteer|leadership|research)\b/);
          if (e) { entries.push({ alias: e[1], team: /TEAM WORK/.test(line), accs: [] }); continue; }
          const a = line.match(/^\s+(A\d+): (.+?)(?: \(shown\))?$/);
          if (a && entries.length) entries[entries.length - 1].accs.push([a[1], a[2]]);
        }
        const used = entries.filter((x) => x.accs.length).slice(0, 4);
        value = {
          strategy: { roleFocus: "Embedded firmware engineer", lead: [used[0].accs[0][0]], excluded: [], spacePlan: "Experience, then projects.", risks: [] },
          summary: { include: false, text: null, sources: [], reason: "not needed" },
          sectionOrder: ["education", "experience", "projects", "skills"],
          entries: used.map((x) => ({ entry: x.alias, reason: "relevant", technologies: [], bullets: x.accs.slice(0, 2).map(([al, t]) => ({ text: claim(t, x.team), sources: [al] })) })),
          skills: [], awards: [], gaps: [],
        };
      } else if (kind === "ats") {
        value = { roleSummary: "Embedded firmware role", requirements: [{ id: "R1", text: "C and C++ firmware under FreeRTOS", importance: "mandatory", kind: "technology", terms: ["C", "FreeRTOS"], alternatives: [], years: null, known: true, matches: [], gap: null, uncertainty: null, action: null }] };
      } else if (kind === "writer") {
        const c: unknown[] = [];
        for (const block of req.prompt.split("<entry ").slice(1)) {
          const team = /<context>TEAM WORK/.test(block);
          for (const m of block.matchAll(/<unit id="(U\d+)"[^>]*>([^<]+?)(?: \{[^<]*)?<\/unit>/g)) c.push({ s: [m[1]], v: "s", a: "feature", t: claim(m[2].trim(), team), r: [3, 3, 3, 3, 3] });
        }
        value = { c };
      } else value = {};
      const raw = JSON.stringify(value);
      const parsed = req.schema.safeParse(req.normalize ? req.normalize(value) : value);
      return parsed.success ? { ok: true, value: parsed.data, usage, raw } : { ok: false, error: `scripted output invalid: ${parsed.error.issues[0]?.message}`, usage, raw };
    },
  };
  return { provider, calls };
}

