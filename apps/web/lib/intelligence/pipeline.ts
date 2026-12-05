/**
 * Resume Intelligence 2.0 pipeline (worker side). Logical stages are combined
 * into as few model calls as possible:
 *
 *   Generation  Call 1  strategy + content selection + writing (one call)
 *               (code)  proposal mapping, fact guard, render + measure pages
 *               Call 3  only if over the page target: one condensation pass
 *   Review      (code)  render PDF/DOCX, extraction checks, ATS compatibility
 *               Call 2  Hiring Manager Review + unified recommendations (one call)
 *               (code)  scores, validation, fact guard, conflicts, cache
 *   Letters     one generation call; one critique call (+ deterministic cross-document checks)
 *
 * Every result records the provider/model/effort that actually ran. A failed
 * or refused call returns an error; nothing is ever substituted.
 */
import { resumeText, SECTION_TITLES, contentHash, type LetterContent, type ResumeContent } from "../studio/content";
import { exportChecks, type AtsCheck } from "../studio/ats";
import { buildDocx, crossValidateDocx, docxText } from "../studio/docx";
import { estimatePages } from "../studio/fit";
import type { Evidence } from "../studio/master";
import { crossValidatePdf, extractPdf, inlineFonts, type PdfRenderer } from "../studio/pdf";
import { applyDecisions, toProposal, type JobContext, type Proposal, type TailorOutput } from "../studio/proposals";
import { codexProvider, providerFor, studioAiConfigFromEnv, type GenerateResult, type ProviderDeps, type StudioProvider, type Usage } from "../studio/providers";
import { blocksText, blocksToHtml, documentTitle, letterBlocks, resumeBlocks, type TemplateId } from "../studio/render";
import { loadSkill, withSkill } from "../studio/writing-skills";
import { LETTER_WORD_TARGETS, wordCount } from "../studio/content";
import { atsCompatibility, type AtsCompatibilityReport, type FileMeasurement } from "./ats-engine";
import type { IntelUsage } from "./cache";
import { PROMPT_VERSIONS, type ModelChoice, type QualityMode } from "./config";
import { evidencePack } from "./evidence";
import { interpretJob, type JobInterpretation } from "./job";
import { letterChecks, toLetterReview, type LetterCheck, type LetterRecommendation, type LetterReview } from "./letter";
import {
  CONDENSE_SYSTEM, GENERATE_SYSTEM, LETTER_GENERATE_SYSTEM, LETTER_REVIEW_SYSTEM, REVIEW_SYSTEM, condensePrompt, generateOutputSchema, generatePrompt,
  letterForReview, letterGenerateOutputSchema, letterGeneratePrompt, letterReviewOutputSchema, letterReviewPrompt, resumeForReview, reviewOutputSchema, reviewPrompt, type GenerateOutput,
} from "./prompts";
import { layoutLines, layoutMetrics, toHiringReview, unifyRecommendations, type HiringReview, type LayoutMetrics, type Recommendation } from "./review";

export type MakeProvider = (choice: ModelChoice) => StudioProvider;

/** The provider for a model choice: Codex with the chosen model and effort, or the existing Gemini router. */
export function defaultMakeProvider(deps: ProviderDeps = {}): MakeProvider {
  return (choice) => {
    const config = studioAiConfigFromEnv();
    if (choice.provider === "codex") return codexProvider({ ...config, codexModel: choice.model, codexEffort: choice.effort ?? "medium" });
    return providerFor("auto", config, deps);
  };
}

export function toIntelUsage(usages: readonly Usage[], choice: ModelChoice, mode: QualityMode, startedAt: number, cache: "hit" | "miss" = "miss"): IntelUsage {
  const all = usages.flatMap((u) => (u.attempts?.length ? u.attempts : [u]));
  const final = usages.at(-1);
  const has = (k: "cachedInputTokens" | "reasoningTokens") => all.some((u) => typeof u[k] === "number");
  return {
    provider: final?.routing?.selected ?? final?.provider ?? choice.provider, model: final?.routing?.model ?? final?.model ?? choice.model, effort: choice.effort, mode,
    inputTokens: all.reduce((s, u) => s + u.inputTokens, 0), cachedInputTokens: has("cachedInputTokens") ? all.reduce((s, u) => s + (u.cachedInputTokens ?? 0), 0) : null,
    outputTokens: all.reduce((s, u) => s + u.outputTokens, 0), reasoningTokens: has("reasoningTokens") ? all.reduce((s, u) => s + (u.reasoningTokens ?? 0), 0) : null,
    durationMs: Date.now() - startedAt, calls: usages.length, retries: Math.max(0, all.length - usages.length),
    costUsd: all.reduce((s, u) => s + u.costUsd, 0), costNote: final?.costNote ?? "", cache,
  };
}

const jobText = (job: JobContext) => [job.title, job.description, ...job.responsibilities, ...job.qualifications].join("\n");

// ---------------------------------------------------------------------------
// Rendering and measurement (same renderer and checks as export)
// ---------------------------------------------------------------------------

export interface Rendered { pages: number; measurement: FileMeasurement }

export async function renderAndMeasure(content: ResumeContent | LetterContent, template: TemplateId, renderer: PdfRenderer, company: string): Promise<Rendered> {
  const kind = content.kind === "resume" ? "resume" : "cover_letter";
  const blocks = content.kind === "resume" ? resumeBlocks(content) : letterBlocks(content);
  const title = documentTitle(content.header.name, kind, company);
  const pdf = await renderer.render(blocksToHtml(blocks, { title, kind, template, fonts: await inlineFonts(template) }));
  const info = await extractPdf(pdf);
  const docx = buildDocx(blocks, { title, author: content.header.name, kind, template });
  const expected = blocksText(blocks);
  const [pdfCross, docxCross] = await Promise.all([crossValidatePdf(pdf, expected), crossValidateDocx(docx, expected)]);
  const headings = content.kind === "resume" ? content.sectionOrder.filter((s) => blocks.some((b) => b.t === "heading" && b.text === SECTION_TITLES[s])).map((s) => SECTION_TITLES[s]) : [];
  const checks: AtsCheck[] = exportChecks({ kind, expected, headings, email: content.header.email, phone: content.header.phone, pageLimit: content.kind === "resume" ? content.pageLimit : 1, pdf: info, docx: docxText(docx), pdfCross, docxCross });
  return { pages: info.pages, measurement: { basis: "rendered_file", text: info.text, pages: info.pages, checks } };
}

async function measurePages(content: ResumeContent, template: TemplateId, renderer: (() => Promise<PdfRenderer>) | null, company: string): Promise<{ pages: number; basis: "measured" | "estimated"; rendered: Rendered | null }> {
  if (renderer) {
    let r: PdfRenderer | null = null;
    try {
      r = await renderer();
      const rendered = await renderAndMeasure(content, template, r, company);
      return { pages: rendered.pages, basis: "measured", rendered };
    } catch { /* fall back to the calibrated estimate; reported as such */ } finally { await r?.close().catch(() => undefined); }
  }
  return { pages: estimatePages(content, template), basis: "estimated", rendered: null };
}

// ---------------------------------------------------------------------------
// Generation
// ---------------------------------------------------------------------------

export interface GenerationResult {
  ok: true;
  proposal: Proposal;
  strategy: GenerateOutput["strategy"];
  pages: { initial: number; final: number; target: number; basis: "measured" | "estimated"; condensed: boolean; unresolved: string | null };
  usage: IntelUsage;
  model: ModelChoice;
  promptVersion: string;
  interpretation: Pick<JobInterpretation, "roleFamily" | "seniority" | "hash">;
  evidence: { included: number; omitted: number };
}

export async function runGeneration(input: {
  base: ResumeContent; evidence: Evidence; job: JobContext; mode: QualityMode; choice: ModelChoice; makeProvider: MakeProvider; template: TemplateId;
  instruction?: string; signal?: AbortSignal; pseudonyms?: readonly (readonly [string, string])[]; renderer?: (() => Promise<PdfRenderer>) | null; record?: (u: Usage) => Promise<void>;
}): Promise<GenerationResult | { ok: false; error: string; cancelled?: boolean; usage?: IntelUsage }> {
  const t0 = Date.now();
  const interp = interpretJob(input.job);
  const pack = evidencePack(input.evidence, interp, jobText(input.job), { current: input.base, pageLimit: input.base.pageLimit });
  const skill = await loadSkill("resume-writer");
  const prefs = input.evidence.letterPreferences.resumePreferences;
  const preferences = prefs ? [prefs.terminology ? `Preferred terminology: ${prefs.terminology.slice(0, 200)}` : "", prefs.detailLevel ? `Detail level: ${prefs.detailLevel}` : "", prefs.bulletLength ? `Bullet length: ${prefs.bulletLength}` : ""].filter(Boolean) : [];
  const provider = input.makeProvider(input.choice);
  const usages: Usage[] = [];
  const call = async <T,>(system: string, prompt: string, schema: import("zod").ZodType<T>): Promise<GenerateResult<T>> => {
    const r = await provider.generate({ system, prompt, schema, signal: input.signal, pseudonyms: input.choice.provider === "auto" ? input.pseudonyms : undefined });
    usages.push(r.usage);
    await input.record?.(r.usage).catch(() => undefined);
    return r;
  };
  const system = withSkill(GENERATE_SYSTEM, "resume-writer", skill);
  const r = await call(system, generatePrompt({ evidenceText: pack.text, job: input.job, interp, current: input.base, pageTarget: input.base.pageLimit, instruction: input.instruction, preferences }), generateOutputSchema);
  if (!r.ok) return { ok: false, error: `${input.choice.label} could not generate the résumé: ${r.error}`, cancelled: r.cancelled, usage: toIntelUsage(usages, input.choice, input.mode, t0) };
  let out: GenerateOutput = r.value;
  let proposal = toProposal(out as TailorOutput, input.base, input.evidence, pack.aliases, "all");
  const acceptAll = (p: Proposal) => applyDecisions(input.base, p, Object.fromEntries(p.changes.map((c) => [c.id, { accept: true }])), input.evidence);
  const first = await measurePages(acceptAll(proposal), input.template, input.renderer ?? null, input.job.company);
  let final = first, condensed = false, unresolved: string | null = null;
  if (first.pages > input.base.pageLimit) {
    // Call 3 (bounded: one pass). The condenser sees the draft as written, not the master records' full text.
    const draft = resumeForReview(acceptAll(proposal)).text;
    const c = await call(withSkill(CONDENSE_SYSTEM, "resume-writer", skill), condensePrompt({ evidenceText: pack.text, interp, draft, overBy: `${first.pages} pages (${first.basis})`, pageTarget: input.base.pageLimit }), generateOutputSchema);
    if (c.ok) {
      const p2 = toProposal(c.value as TailorOutput, input.base, input.evidence, pack.aliases, "all");
      const m2 = await measurePages(acceptAll(p2), input.template, input.renderer ?? null, input.job.company);
      if (m2.pages < first.pages || m2.pages <= input.base.pageLimit) { proposal = p2; out = { ...c.value, strategy: { ...out.strategy, spacePlan: `${out.strategy.spacePlan} Condensed: ${c.value.strategy.spacePlan}`.slice(0, 800) } }; final = m2; condensed = true; }
    }
    if (final.pages > input.base.pageLimit) unresolved = `Still ${final.pages} pages against a ${input.base.pageLimit}-page target after one condensation pass. Options: accept the proposal and use "Trim to fit" (removes the lowest-priority bullets), drop a project, or choose a two-page target.`;
  }
  return {
    ok: true, proposal, strategy: out.strategy,
    pages: { initial: first.pages, final: final.pages, target: input.base.pageLimit, basis: final.basis, condensed, unresolved },
    usage: toIntelUsage(usages, input.choice, input.mode, t0), model: input.choice, promptVersion: PROMPT_VERSIONS.generate,
    interpretation: { roleFamily: interp.roleFamily, seniority: interp.seniority, hash: interp.hash },
    evidence: { included: pack.selected.experiences.length, omitted: pack.omitted.length },
  };
}

// ---------------------------------------------------------------------------
// Résumé review (ATS + Hiring Manager Review + unified recommendations)
// ---------------------------------------------------------------------------

export interface ResumeIntelResult {
  versions: { document: string; documentHash: string; job: string; evidence: string; prompt: string; template: TemplateId; pageTarget: number };
  ats: AtsCompatibilityReport;
  hiring: HiringReview;
  layout: LayoutMetrics;
  recommendations: Recommendation[];
  dropped: string[];
  interpretation: Pick<JobInterpretation, "roleFamily" | "seniority" | "hash">;
  usage: IntelUsage;
  model: ModelChoice;
  createdAt: string;
}

export async function runResumeReview(input: {
  resume: { id: string; version: number; content: ResumeContent }; evidence: Evidence; job: JobContext; mode: QualityMode; choice: ModelChoice; makeProvider: MakeProvider;
  template: TemplateId; signal?: AbortSignal; pseudonyms?: readonly (readonly [string, string])[]; renderer?: (() => Promise<PdfRenderer>) | null; record?: (u: Usage) => Promise<void>;
}): Promise<{ ok: true; result: ResumeIntelResult } | { ok: false; error: string; cancelled?: boolean }> {
  const t0 = Date.now();
  const content = input.resume.content;
  const documentHash = contentHash(content);
  const interp = interpretJob(input.job);
  const measured = await measurePages(content, input.template, input.renderer ?? null, input.job.company);
  const ats = atsCompatibility({ content, documentHash, job: input.job, evidence: input.evidence, file: measured.rendered?.measurement ?? null });
  const layout = layoutMetrics(content, input.template, measured.basis === "measured" ? measured.pages : null);
  const pack = evidencePack(input.evidence, interp, jobText(input.job), { current: content, pageLimit: content.pageLimit });
  const { text, locators } = resumeForReview(content);
  const checks = ats.findings.slice(0, 14).map((f) => `- (${f.id}) [${f.severity}] ${f.title}: ${f.detail.slice(0, 220)}`);
  checks.push(`- ATS compatibility ${ats.score ?? "n/a"} (${ats.basis}); mandatory ${ats.categories.mandatory.score ?? "n/a"}, skills ${ats.categories.skills.score ?? "n/a"}, parsing ${ats.categories.parsing.score ?? "n/a"}.`);
  if (ats.genuineGaps.length) checks.push(`- Genuine gaps (no supporting evidence; never add): ${ats.genuineGaps.map((g) => g.text.slice(0, 80)).join(" | ")}`);
  const provider = input.makeProvider(input.choice);
  const r = await provider.generate({ system: REVIEW_SYSTEM, prompt: reviewPrompt({ resumeText: text, pageTarget: content.pageLimit, job: input.job, interp, evidenceText: pack.text, checks, layout: layoutLines(layout) }), schema: reviewOutputSchema, signal: input.signal, pseudonyms: input.choice.provider === "auto" ? input.pseudonyms : undefined });
  await input.record?.(r.usage).catch(() => undefined);
  if (!r.ok) return { ok: false, error: `${input.choice.label} could not review this version: ${r.error}`, cancelled: r.cancelled };
  const hiring = toHiringReview(r.value, pack.aliases, input.evidence, measured.basis === "measured");
  const unified = unifyRecommendations({ review: r.value, ats, layout, content, evidence: input.evidence, aliases: pack.aliases, locators, document: { id: input.resume.id, version: input.resume.version }, jobHash: input.job.hash });
  return {
    ok: true,
    result: {
      versions: { document: input.resume.id, documentHash, job: input.job.hash, evidence: input.evidence.hash, prompt: PROMPT_VERSIONS.hiringReview, template: input.template, pageTarget: content.pageLimit },
      ats, hiring, layout, recommendations: unified.recommendations, dropped: unified.dropped,
      interpretation: { roleFamily: interp.roleFamily, seniority: interp.seniority, hash: interp.hash },
      usage: toIntelUsage([r.usage], input.choice, input.mode, t0), model: input.choice, createdAt: new Date().toISOString(),
    },
  };
}

// ---------------------------------------------------------------------------
// Cover letters
// ---------------------------------------------------------------------------

export async function runLetterGeneration(input: {
  evidence: Evidence; job: JobContext; resume: ResumeContent | null; options: { tone: LetterContent["tone"]; length: LetterContent["length"]; instructions: string };
  mode: QualityMode; choice: ModelChoice; makeProvider: MakeProvider; signal?: AbortSignal; pseudonyms?: readonly (readonly [string, string])[]; record?: (u: Usage) => Promise<void>;
}) {
  const t0 = Date.now();
  const interp = interpretJob(input.job);
  const pack = evidencePack(input.evidence, interp, jobText(input.job), { current: input.resume, pageLimit: 1 });
  const tone = { formal: "formal and precise", conversational: "warm, plain and conversational (still professional)", concise: "brief and direct" }[input.options.tone];
  const skill = await loadSkill("cover-letter-writer");
  const resumeTextForLetter = input.resume ? resumeText({ ...input.resume, header: { ...input.resume.header, email: "", phone: "", links: [] } }) : null;
  const r = await input.makeProvider(input.choice).generate({
    system: withSkill(LETTER_GENERATE_SYSTEM, "cover-letter-writer", skill),
    prompt: letterGeneratePrompt({ evidenceText: pack.text, job: input.job, interp, resumeText: resumeTextForLetter, tone, words: LETTER_WORD_TARGETS[input.options.length], instructions: input.options.instructions }),
    schema: letterGenerateOutputSchema, signal: input.signal, pseudonyms: input.choice.provider === "auto" ? input.pseudonyms : undefined,
  });
  await input.record?.(r.usage).catch(() => undefined);
  if (!r.ok) return { ok: false as const, error: `${input.choice.label} could not write the letter: ${r.error}`, cancelled: r.cancelled };
  return { ok: true as const, value: r.value, aliases: pack.aliases, usage: toIntelUsage([r.usage], input.choice, input.mode, t0), promptVersion: PROMPT_VERSIONS.letterGenerate };
}

export interface LetterIntelResult {
  versions: { document: string; documentHash: string; resume: string | null; job: string; evidence: string; prompt: string };
  checks: LetterCheck[];
  review: LetterReview;
  recommendations: LetterRecommendation[];
  dropped: string[];
  pages: { count: number; basis: "measured" | "estimated" };
  words: number;
  usage: IntelUsage;
  model: ModelChoice;
  createdAt: string;
}

export async function runLetterReview(input: {
  letter: { id: string; version: number; content: LetterContent }; resume: { id: string; content: ResumeContent } | null; evidence: Evidence; job: JobContext;
  mode: QualityMode; choice: ModelChoice; makeProvider: MakeProvider; template: TemplateId; signal?: AbortSignal; pseudonyms?: readonly (readonly [string, string])[]; renderer?: (() => Promise<PdfRenderer>) | null; record?: (u: Usage) => Promise<void>;
}): Promise<{ ok: true; result: LetterIntelResult } | { ok: false; error: string; cancelled?: boolean }> {
  const t0 = Date.now();
  const interp = interpretJob(input.job);
  const target = LETTER_WORD_TARGETS[input.letter.content.length];
  const checks = letterChecks(input.letter.content, input.resume?.content ?? null, input.evidence, { title: input.job.title, company: input.job.company, text: input.job.description }, target);
  let pages = { count: 1, basis: "estimated" as "measured" | "estimated" };
  if (input.renderer) {
    let rr: PdfRenderer | null = null;
    try { rr = await input.renderer(); const m = await renderAndMeasure(input.letter.content, input.template, rr, input.job.company); pages = { count: m.pages, basis: "measured" }; } catch { /* estimate */ } finally { await rr?.close().catch(() => undefined); }
  }
  const pack = evidencePack(input.evidence, interp, jobText(input.job), { current: input.resume?.content ?? null, pageLimit: 1 });
  const words = wordCount(input.letter.content.paragraphs.map((p) => p.text).join(" "));
  const r = await input.makeProvider(input.choice).generate({
    system: LETTER_REVIEW_SYSTEM,
    prompt: letterReviewPrompt({ letterText: letterForReview(input.letter.content), resumeText: input.resume ? resumeText({ ...input.resume.content, header: { ...input.resume.content.header, email: "", phone: "", links: [] } }) : null, job: input.job, interp, evidenceText: pack.text, checks: [...checks.filter((c) => c.status !== "pass").map((c) => `- [${c.status}] ${c.label}: ${c.detail}`), `- Rendered pages: ${pages.count} (${pages.basis})`], words, target }),
    schema: letterReviewOutputSchema, signal: input.signal, pseudonyms: input.choice.provider === "auto" ? input.pseudonyms : undefined,
  });
  await input.record?.(r.usage).catch(() => undefined);
  if (!r.ok) return { ok: false, error: `${input.choice.label} could not review the letter: ${r.error}`, cancelled: r.cancelled };
  const mapped = toLetterReview(r.value, input.letter.content, input.evidence, pack.aliases, { id: input.letter.id, version: input.letter.version, jobHash: input.job.hash });
  return {
    ok: true,
    result: {
      versions: { document: input.letter.id, documentHash: contentHash(input.letter.content), resume: input.resume?.id ?? null, job: input.job.hash, evidence: input.evidence.hash, prompt: PROMPT_VERSIONS.letterReview },
      checks, review: mapped.review, recommendations: mapped.recommendations, dropped: mapped.dropped, pages, words,
      usage: toIntelUsage([r.usage], input.choice, input.mode, t0), model: input.choice, createdAt: new Date().toISOString(),
    },
  };
}
