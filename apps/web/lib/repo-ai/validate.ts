/**
 * Source-grounded validation of model output (M16F). Nothing the model says is trusted: every reference is checked against the
 * exact files that were sent, numbers must be present in the cited source, technologies must be named in it, and statuses are
 * downgraded to what the evidence class supports. Pure: no database, no model, no network.
 */
import { createHash } from "node:crypto";
import { safeRepoPath } from "../repo-index/classify";
import { competencyIds, type CompetencyDef } from "../profile/competencies";
import type { SourceText } from "./payload";
import type { EvidenceClass, OverviewOutput, Proposal, Ref, Rejection, SubsystemOutput, ValidMetric, ValidProposal, ValidRef, ValidTechnology } from "./types";

export interface GroundedItem { text: string; refs: ValidRef[]; grounded: boolean }
export interface ValidUnderstanding { summary: string; responsibilities: GroundedItem[]; interfaces: GroundedItem[]; mechanisms: GroundedItem[]; dependencies: string[] }
export interface ValidationResult { understanding: ValidUnderstanding; proposals: ValidProposal[]; rejections: Rejection[]; injectionSuspected: string[] }

const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
const fileText = (s: SourceText) => s.lines.join("\n");
const IMPL: ReadonlySet<EvidenceClass> = new Set(["implementation", "test", "benchmark"]);

class Ctx {
  rejections: Rejection[] = [];
  constructor(readonly sources: Map<string, SourceText>, readonly subsystem: string) {}
  reject(code: Rejection["code"], where: string, detail: string) { this.rejections.push({ code, where, detail: detail.slice(0, 200) }); }
}

function checkRef(ref: Ref, ctx: Ctx, where: string): ValidRef | null {
  const path = ref.path.trim();
  const src = safeRepoPath(path) ? ctx.sources.get(path) : undefined;
  if (!src) { ctx.reject("ref_path_unknown", where, `"${path.slice(0, 120)}" was not part of the supplied sources`); return null; }
  const hasLines = ref.lineStart !== undefined;
  const start = ref.lineStart ?? null; const end = ref.lineEnd ?? ref.lineStart ?? null;
  if (hasLines && (start! < 1 || end! < start! || end! > src.lines.length)) { ctx.reject("ref_lines_out_of_range", where, `${path}:${start}-${end} (file has ${src.lines.length} lines)`); return null; }
  if (ref.quote) {
    const window = hasLines ? src.lines.slice(Math.max(0, start! - 3), end! + 2).join("\n") : fileText(src);
    if (!norm(window).includes(norm(ref.quote))) { ctx.reject("quote_not_found", where, `quote not found in ${path}`); return null; }
  }
  return { path, blobSha: src.blobSha, lineStart: start, lineEnd: end, evidence: src.evidence };
}
const checkRefs = (refs: readonly Ref[], ctx: Ctx, where: string) => refs.map((r) => checkRef(r, ctx, where)).filter((r): r is ValidRef => !!r);
const dedupeRefs = (refs: ValidRef[]) => { const seen = new Set<string>(); return refs.filter((r) => { const k = `${r.path}:${r.lineStart}:${r.lineEnd}`; if (seen.has(k)) return false; seen.add(k); return true; }); };

// ---- metrics --------------------------------------------------------------------------------------------------------
const NUM = /\d[\d,]*(?:\.\d+)?/g;
const num = (s: string) => Number(s.replace(/,/g, ""));
export const numbersIn = (s: string) => (s.match(NUM) ?? []).map(num);

function parseSide(s: string): { low: number | null; high: number | null; qualifier: ValidMetric["qualifier"] } {
  const nums = numbersIn(s);
  if (!nums.length) return { low: null, high: null, qualifier: "exact" };
  const t = s.toLowerCase();
  const range = /\d\s*(?:-|–|—|to)\s*\d/.test(t) && nums.length >= 2;
  if (range) return { low: Math.min(nums[0], nums[1]), high: Math.max(nums[0], nums[1]), qualifier: "range" };
  const q: ValidMetric["qualifier"] = /(?:^|[\s(])(?:~|≈|approx(?:\.|imately)?|about|around|roughly|circa)\s*\d/.test(t) ? "approx"
    : /(?:at least|more than|over|exceeds?|≥|>=|>)\s*\d/.test(t) ? "at_least" : /(?:at most|up to|under|less than|below|≤|<=|<)\s*\d/.test(t) ? "at_most" : "exact";
  return { low: nums[0], high: nums[0], qualifier: q };
}
/** Deterministic parse. The model's own interpretation is ignored: ranges and approximations are never collapsed. */
export function parseMetricText(text: string): { qualifier: ValidMetric["qualifier"]; low: number | null; high: number | null; baseline: { low: number | null; high: number | null } | null } {
  const parts = text.split(/\s(?:to|->|→)\s(?=[~≈]?\s*\d)/i);
  if (parts.length === 2 && numbersIn(parts[0]).length && numbersIn(parts[1]).length) {
    const b = parseSide(parts[0]); const r = parseSide(parts[1]);
    return { qualifier: r.qualifier, low: r.low, high: r.high, baseline: { low: b.low, high: b.high } };
  }
  const r = parseSide(text); return { qualifier: r.qualifier, low: r.low, high: r.high, baseline: null };
}

function checkMetric(m: Proposal["metrics"][number], ctx: Ctx, where: string): ValidMetric | null {
  const ref = checkRef(m.ref, ctx, where);
  if (!ref) return null;
  if (ref.evidence !== "result" && ref.evidence !== "documentation") { ctx.reject("metric_unsupported", where, `"${m.originalText}" appears in ${ref.evidence} code, which is not a recorded or documented result`); return null; }
  const text = norm(fileText(ctx.sources.get(ref.path)!)).replace(/(\d),(\d)/g, "$1$2");
  const claimed = norm(m.originalText).replace(/(\d),(\d)/g, "$1$2");
  const nums = numbersIn(m.originalText);
  const verbatim = text.includes(claimed);
  const everyNumber = nums.length > 0 && nums.every((n) => new RegExp(`(^|[^\\d.])${String(n).replace(".", "\\.")}(?![\\d])`).test(text));
  const quoted = m.ref.quote ? norm(m.ref.quote).replace(/(\d),(\d)/g, "$1$2") : "";
  const unitOk = !m.unit || claimed.includes(m.unit.toLowerCase()) || quoted.includes(m.unit.toLowerCase());
  if (!nums.length || !(verbatim || (everyNumber && !!quoted && nums.every((n) => quoted.includes(String(n))))) || !unitOk) {
    ctx.reject("metric_unsupported", where, `"${m.originalText}" is not supported by ${ref.path}`); return null;
  }
  const p = parseMetricText(m.originalText);
  return { name: m.name, unit: m.unit, originalText: m.originalText.trim(), context: m.context ?? null, qualifier: p.qualifier, low: p.low, high: p.high, provenance: ref.evidence === "result" ? "recorded" : "documented", ref };
}

// ---- technologies, competencies ------------------------------------------------------------------------------------
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function checkTechnology(t: Proposal["technologies"][number], proposalRefs: ValidRef[], ctx: Ctx, where: string): ValidTechnology | null {
  const refs = checkRefs(t.refs, ctx, where);
  const pool = refs.length ? refs : proposalRefs;
  const re = new RegExp(`(^|[^A-Za-z0-9])${esc(t.name.trim())}($|[^A-Za-z0-9])`, "i");
  const hit = (cls: (c: EvidenceClass) => boolean) => pool.some((r) => cls(r.evidence) && re.test(fileText(ctx.sources.get(r.path)!)));
  const evidence = hit((c) => c === "implementation" || c === "test" || c === "benchmark") ? "used_in_source" as const : hit((c) => c === "manifest" || c === "build") ? "declared_only" as const : hit((c) => c === "documentation") ? "documented_only" as const : null;
  if (!evidence) { ctx.reject("technology_not_in_source", where, `"${t.name}" is not named in the cited sources`); return null; }
  return { name: t.name.trim(), role: t.role, evidence, refs: dedupeRefs(refs.length ? refs : proposalRefs).slice(0, 3) };
}

const EXPERIMENTAL_PATH = /(^|[/_.-])(experiment(al)?s?|prototype|scratch|wip|poc|sandbox|draft|spike)([/_.-]|$)/i;
const INCOMPLETE_TEXT = /\b(NotImplementedError|not implemented|unimplemented!?|todo!\(|TODO: implement|stub(bed)?)\b/i;

// ---- proposals ----------------------------------------------------------------------------------------------------
const TRIVIAL_TITLE = /^(add|update|fix|set ?up|configure|bump|upgrade|install)\s+(a\s+|the\s+)?(readme|gitignore|dependenc(y|ies)|package(\.json)?|config(uration)?|lint(er)?|formatting|typos?|licen[cs]e)\b/i;
const tokens = (s: string) => new Set(norm(s).split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w)));
const STOP = new Set(["the", "and", "for", "with", "that", "this", "from", "into", "using", "implementation", "implemented", "system", "based", "module"]);
export const similarity = (a: string, b: string) => { const x = tokens(a), y = tokens(b); if (!x.size || !y.size) return 0; let n = 0; for (const t of x) if (y.has(t)) n++; return n / (x.size + y.size - n); };

export function proposalKey(subsystem: string, refs: readonly ValidRef[]): string {
  const code = refs.filter((r) => IMPL.has(r.evidence)); const paths = [...new Set((code.length ? code : refs).map((r) => r.path))].sort();
  return createHash("sha256").update(`${subsystem}\n${paths.join("\n")}`).digest("hex").slice(0, 32);
}

function checkProposal(p: Proposal, ctx: Ctx, idx: number): ValidProposal | null {
  const where = `${ctx.subsystem}#${idx + 1} "${p.title.slice(0, 60)}"`;
  const refs = dedupeRefs(checkRefs(p.refs, ctx, where));
  if (!refs.length) { ctx.reject("no_valid_refs", where, "no reference survived validation; proposal dropped"); return null; }
  const code = refs.filter((r) => IMPL.has(r.evidence));
  const files = new Set(code.map((r) => r.path));
  const lines = code.reduce((n, r) => n + (r.lineStart ? (r.lineEnd ?? r.lineStart) - r.lineStart + 1 : ctx.sources.get(r.path)!.lines.length), 0);
  if (TRIVIAL_TITLE.test(p.title) || !code.length || (files.size < 2 && lines < 40)) { ctx.reject("trivial", where, code.length ? "single small change; not a distinct accomplishment" : "supported only by manifests, build files or documentation"); return null; }

  const limitations = [...p.limitations];
  const inferences: string[] = [];
  const facts: ValidProposal["facts"] = [];
  for (const f of p.facts) {
    const fr = dedupeRefs(checkRefs(f.refs, ctx, where));
    if (f.basis === "inferred" || !fr.length) { inferences.push(f.statement); ctx.reject(f.basis === "inferred" ? "inference_separated" : "no_valid_refs", where, f.statement); continue; }
    const basis = f.basis === "observed" && !fr.some((r) => IMPL.has(r.evidence) || r.evidence === "manifest" || r.evidence === "build") ? "documented" : f.basis;
    facts.push({ statement: f.statement, basis, refs: fr });
  }

  let status = p.status;
  const anyIncomplete = code.some((r) => INCOMPLETE_TEXT.test(fileText(ctx.sources.get(r.path)!)));
  if (status === "implemented" && (code.some((r) => EXPERIMENTAL_PATH.test(r.path)) || anyIncomplete)) { status = "experimental"; limitations.push(anyIncomplete ? "Cited code contains unimplemented or stub sections." : "Located in an experimental or prototype path."); }
  if ((status === "implemented" || status === "experimental") && !code.some((r) => r.evidence === "implementation")) { ctx.reject("implementation_not_evidenced", where, `status "${status}" downgraded to documented_only`); status = "documented_only"; }

  const technologies = p.technologies.map((t) => checkTechnology(t, refs, ctx, where)).filter((t): t is ValidTechnology => !!t);
  const competencies = [] as ValidProposal["competencies"];
  for (const c of p.competencies) {
    if (!competencyIds.has(c.id)) { ctx.reject("competency_unknown", where, c.id); continue; }
    if (status === "documented_only" || !code.some((r) => r.evidence === "implementation")) { ctx.reject("competency_dependency_only", where, `${c.id}: not supported by implementation evidence`); continue; }
    if (!competencies.some((x) => x.id === c.id)) competencies.push({ id: c.id, rationale: c.rationale });
  }

  const metrics = p.metrics.map((m) => checkMetric(m, ctx, where)).filter((m): m is ValidMetric => !!m);
  let validation: ValidProposal["validation"] = null;
  if (p.validation) {
    const vr = dedupeRefs(checkRefs(p.validation.refs, ctx, where));
    let executed = p.validation.executed;
    if (executed === "recorded" && !vr.some((r) => r.evidence === "result")) { ctx.reject("validation_not_recorded", where, "no result artefact cited; downgraded"); executed = vr.some((r) => r.evidence === "test" || r.evidence === "benchmark") ? "present" : "none"; }
    if (executed === "present" && !vr.some((r) => r.evidence === "test" || r.evidence === "benchmark")) executed = "none";
    validation = { method: p.validation.method, executed, refs: vr };
    if (executed !== "recorded") limitations.push(executed === "present" ? "Tests or benchmarks exist; no recorded execution result was found." : "No validation evidence was found.");
  }
  let outcome = p.outcome;
  if (outcome && !facts.length && !metrics.length) { inferences.push(outcome); ctx.reject("inference_separated", where, "outcome without supporting fact or metric"); outcome = null; }

  return {
    title: p.title.trim(), problem: p.problem, implementation: p.implementation, decisions: p.decisions, technologies, competencies, outcome, validation, metrics, status,
    facts, inferences, refs, limitations: [...new Set(limitations)], confidence: Math.round(p.confidence * 100) / 100, subsystem: ctx.subsystem, proposalKey: proposalKey(ctx.subsystem, refs),
  };
}

const RANK = { implemented: 3, experimental: 2, documented_only: 1, planned: 0 } as const;
/** Groups near-duplicates (same files or very similar wording) into one contribution and caps the number per subsystem. */
export function consolidate(list: ValidProposal[], ctx: Pick<Ctx, "reject">, cap: number): ValidProposal[] {
  const out: ValidProposal[] = [];
  for (const p of [...list].sort((a, b) => b.confidence - a.confidence || a.title.localeCompare(b.title))) {
    const twin = out.find((o) => o.proposalKey === p.proposalKey || similarity(`${o.title} ${o.implementation}`, `${p.title} ${p.implementation}`) >= 0.6);
    if (!twin) { out.push(p); continue; }
    ctx.reject("duplicate_merged", p.subsystem, `"${p.title}" merged into "${twin.title}"`);
    twin.refs = dedupeRefs([...twin.refs, ...p.refs]);
    for (const t of p.technologies) if (!twin.technologies.some((x) => x.name.toLowerCase() === t.name.toLowerCase())) twin.technologies.push(t);
    for (const c of p.competencies) if (!twin.competencies.some((x) => x.id === c.id)) twin.competencies.push(c);
    for (const m of p.metrics) if (!twin.metrics.some((x) => norm(x.originalText) === norm(m.originalText))) twin.metrics.push(m);
    twin.facts.push(...p.facts.filter((f) => !twin.facts.some((x) => x.statement === f.statement)));
    twin.inferences.push(...p.inferences);
    if (RANK[p.status] < RANK[twin.status]) { twin.status = p.status; twin.limitations.push("Merged proposals disagreed on completion; the more conservative status was kept."); }
    twin.limitations = [...new Set([...twin.limitations, ...p.limitations])];
    twin.proposalKey = proposalKey(twin.subsystem, twin.refs);
  }
  const rank = (p: ValidProposal) => RANK[p.status] * 2 + p.confidence + Math.min(2, p.metrics.length) + Math.min(2, p.facts.length) * 0.5;
  const kept = out.sort((a, b) => rank(b) - rank(a)).slice(0, cap);
  for (const d of out.slice(cap)) ctx.reject("over_cap", d.subsystem, `"${d.title}" exceeded the per-subsystem limit of ${cap}`);
  return kept;
}

export function validateSubsystemOutput(out: SubsystemOutput, sources: Map<string, SourceText>, subsystem: string, opts: { maxProposals?: number } = {}): ValidationResult {
  const ctx = new Ctx(sources, subsystem);
  const items = (xs: SubsystemOutput["understanding"]["responsibilities"], label: string): GroundedItem[] => xs.map((x) => { const refs = dedupeRefs(checkRefs(x.refs, ctx, `${subsystem} ${label}`)); return { text: x.text, refs, grounded: refs.length > 0 }; });
  const u = out.understanding;
  const understanding: ValidUnderstanding = { summary: u.summary, responsibilities: items(u.responsibilities, "responsibility"), interfaces: items(u.interfaces, "interface"), mechanisms: items(u.mechanisms, "mechanism"), dependencies: u.dependencies };
  const valid = out.contributions.map((p, i) => checkProposal(p, ctx, i)).filter((p): p is ValidProposal => !!p);
  const proposals = consolidate(valid, ctx, opts.maxProposals ?? 4);
  return { understanding, proposals, rejections: ctx.rejections, injectionSuspected: [...sources.values()].filter((s) => s.injectionSuspected).map((s) => s.path) };
}

export interface ValidOverview { purpose: string; architecture: string; components: { name: string; role: string; subsystem: string | null; refs: ValidRef[]; grounded: boolean }[]; limitations: string[] }
export function validateOverview(out: OverviewOutput, sources: Map<string, SourceText>, knownSubsystems: readonly string[]): { overview: ValidOverview; rejections: Rejection[] } {
  const ctx = new Ctx(sources, "(repository)");
  const components = out.components.map((c) => {
    const refs = dedupeRefs(checkRefs(c.refs, ctx, `component ${c.name}`));
    const subsystem = c.subsystem && knownSubsystems.includes(c.subsystem) ? c.subsystem : null;
    return { name: c.name, role: c.role, subsystem, refs, grounded: refs.length > 0 || subsystem !== null };
  });
  return { overview: { purpose: out.purpose, architecture: out.architecture, components, limitations: [...out.limitations, "Overview is derived from documentation and deterministic structure; documentation describes intent, not proof of implementation."] }, rejections: ctx.rejections };
}
export type { CompetencyDef };
