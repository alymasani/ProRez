/**
 * M16J controlled résumé quality benchmark: pure, deterministic building blocks (no database, no network, no model call).
 *
 *  - four experimental arms whose evidence is built so that C and D differ ONLY by approved GitHub-derived evidence;
 *  - a run ledger + guarded provider that enforces the approved planning ceilings (attempts, input, output) and the pre-registered call plan;
 *  - blind, anonymised review packets and the scoring rubric (weights, mandatory gates);
 *  - the diagnostic comparison (selection, retention, provenance, utilisation, tokens) computed from a produced résumé.
 *
 * Nothing here optimises the composer or prompts: it only measures what the shipped pipelines produce.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { cliJsonSchema } from "../projects/providers/planner";
import { evidenceUnits, preservesFact } from "../composition/evidence";
import type { EvidenceUnit } from "../composition/types";
import { contentHash, resumeText, type ResumeContent } from "../studio/content";
import type { Evidence } from "../studio/master";
import { parseStructured, type GenerateRequest, type GenerateResult, type StudioProvider, type Usage } from "../studio/providers";
import { applyProjection, semanticHash, type ProjectedItem, type Projection } from "../profile/projection";
import { asStructured } from "../profile/types";

// ---------------------------------------------------------------------------
// Arms and ceilings
// ---------------------------------------------------------------------------

export const ARM_IDS = ["A", "B", "C", "D"] as const;
export type ArmId = (typeof ARM_IDS)[number];
export const ARM_DEFS: Record<ArmId, { composer: "m14b" | "m15"; evidence: "legacy" | "structured" | "structured+github"; summary: string }> = {
  A: { composer: "m14b", evidence: "legacy", summary: "M14B independent generation + legacy evidence (today's production baseline)" },
  B: { composer: "m15", evidence: "legacy", summary: "M15 composition + legacy evidence (composer change alone: A vs B)" },
  C: { composer: "m15", evidence: "structured", summary: "M15 + owner-approved structured evidence (B vs C)" },
  D: { composer: "m15", evidence: "structured+github", summary: "M15 + approved structured and GitHub-derived evidence (C vs D)" },
};

/** Planning ceilings from the owner (NOT authorisation to execute and NOT targets to consume). */
export const PLANNING_CEILINGS = { jobs: 1, variants: 4, providerAttempts: 10, inputTokens: 300_000, outputTokens: 70_000 } as const;
/** Fixed configuration shared by every arm. */
export const FIXED = { provider: "codex", model: "gpt-6.2-sol", effort: "medium", template: "jakes", pageLimit: 1 } as const;

/** Measured Codex overhead (docs/m16/TOKEN_ESTIMATE.md): input ≈ 9,700 + chars / 2.95 per call. */
export const CODEX_OVERHEAD_TOKENS = 9_700;
export const CODEX_CHARS_PER_TOKEN = 2.95;
export const codexInputTokens = (chars: number) => CODEX_OVERHEAD_TOKENS + Math.ceil(chars / CODEX_CHARS_PER_TOKEN);

// ---------------------------------------------------------------------------
// Evidence per arm (C and D differ only by approved GitHub-derived evidence)
// ---------------------------------------------------------------------------

export interface ArmEvidence { A: Evidence; B: Evidence; C: Evidence; D: Evidence }

/** Splits one projection of approved rows into the owner-enrichment lane (legacy-linked) and the GitHub-derived lane (synthetic accomplishments). */
export function splitProjection(p: Projection): { structured: Projection; github: Projection } {
  const lane = (items: ProjectedItem[]): Projection => ({ items, semanticHash: items.length ? semanticHash(items) : null });
  return { structured: lane(p.items.filter((i) => i.legacyAccomplishmentId !== null)), github: lane(p.items.filter((i) => i.legacyAccomplishmentId === null)) };
}

export function armEvidence(input: { legacy: Evidence; structured: Projection | null; github: Projection | null }): ArmEvidence {
  const C = input.structured?.items.length ? applyProjection(input.legacy, input.structured) : input.legacy;
  const D = input.github?.items.length ? applyProjection(C, input.github) : C;
  return { A: input.legacy, B: input.legacy, C, D };
}

/** Violations of the experimental design. Empty = valid: D equals C plus synthetic, GitHub-origin accomplishments, nothing else. */
export function verifyArmInvariants(e: ArmEvidence): string[] {
  const out: string[] = [];
  if (contentHash(e.A) !== contentHash(e.B)) out.push("A and B must share identical evidence");
  const cIds = new Set(e.C.experiences.flatMap((x) => x.accomplishments.map((a) => a.id)));
  const added = e.D.experiences.flatMap((x) => x.accomplishments.filter((a) => !cIds.has(a.id)).map((a) => ({ a, experienceId: x.id })));
  for (const { a } of added) {
    const st = asStructured(a.structured);
    if (!st || (st.origin !== "ai_extracted" && st.origin !== "github_deterministic")) out.push(`D adds ${a.id}, which is not GitHub-derived evidence`);
    if (a.verification !== "verified") out.push(`D adds ${a.id} that is not verified`);
  }
  const same = (k: string, a: unknown, b: unknown) => { if (contentHash(a) !== contentHash(b)) out.push(`C and D differ in ${k}`); };
  same("header", e.C.header, e.D.header); same("summary", e.C.summary, e.D.summary); same("awards", e.C.awards, e.D.awards);
  same("skills", e.C.skills, e.D.skills); same("letterPreferences", e.C.letterPreferences, e.D.letterPreferences); same("userId", e.C.userId, e.D.userId);
  if (e.C.experiences.length !== e.D.experiences.length || e.C.experiences.some((x, i) => x.id !== e.D.experiences[i].id)) out.push("C and D must list the same entries in the same order");
  const addedIds = new Set(added.map((x) => x.a.id));
  for (const x of e.D.experiences) {
    const c = e.C.experiences.find((y) => y.id === x.id);
    if (!c) continue;
    same(`entry ${x.title} (fields)`, { ...c, accomplishments: undefined }, { ...x, accomplishments: undefined });
    same(`entry ${x.title} (accomplishments other than GitHub-derived)`, c.accomplishments, x.accomplishments.filter((a) => !addedIds.has(a.id)));
  }
  if (added.length && e.C.hash === e.D.hash) out.push("D adds evidence but its hash equals C's: caches would be shared across arms");
  if (new Set([e.A.hash, e.C.hash, e.D.hash]).size < (e.C.hash === e.A.hash ? 2 : 3)) out.push("evidence hashes collide across arms");
  return out;
}

// ---------------------------------------------------------------------------
// Call plan, ledger and guarded provider
// ---------------------------------------------------------------------------

export interface PlannedStep { id: string; arm: ArmId | "shared"; kind: "ats_context" | "generate" | "writer"; /** Attempts allowed without further approval. */ attempts: 1; note: string; /** Estimated need (input tokens, typical output tokens), reserved for every not-yet-sent step so an early call cannot starve a later arm. */ reserve?: { input: number; output: number } }
export interface AttemptRecord {
  n: number; step: string; ok: boolean; error: string | null; refused: boolean;
  requestedModel: string | null; servedModel: string | null; modelVerified: boolean | null; effort: string | null;
  inputTokens: number; cachedInputTokens: number; outputTokens: number; reasoningTokens: number; latencyMs: number; promptChars: number; estimatedInput: number;
}

export interface LedgerOptions { ceilings?: { providerAttempts: number; inputTokens: number; outputTokens: number }; plan: readonly PlannedStep[]; /** Conditional (repair/corrective) calls the owner approved after seeing the primary results: step id → extra attempts. */ approvedExtra?: Readonly<Record<string, number>> }
export class RunLedger {
  readonly attempts: AttemptRecord[] = [];
  private readonly count = new Map<string, number>();
  readonly ceilings: { providerAttempts: number; inputTokens: number; outputTokens: number };
  constructor(private readonly o: LedgerOptions) { this.ceilings = o.ceilings ?? PLANNING_CEILINGS; }
  get sent() { return this.attempts.filter((a) => !a.refused).length; }
  get inputSpent() { return this.attempts.filter((a) => !a.refused).reduce((s, a) => s + a.inputTokens, 0); }
  get outputSpent() { return this.attempts.filter((a) => !a.refused).reduce((s, a) => s + a.outputTokens, 0); }
  /** Returns the refusal reason, or null when the attempt may be sent. A refusal is never retried by this class. */
  check(step: string, estimatedInput: number): string | null {
    const planned = this.o.plan.find((p) => p.id === step);
    if (!planned) return `step "${step}" is not in the approved call plan`;
    const allowed = planned.attempts + (this.o.approvedExtra?.[step] ?? 0);
    if ((this.count.get(step) ?? 0) >= allowed) return `deferred: "${step}" already used its ${allowed} planned attempt(s); a repair or corrective call needs the owner's explicit approval`;
    // Budget check that accounts for every arm still to run: this call plus all unsent planned steps must fit.
    const remaining = this.o.plan.filter((p) => p.id !== step && (this.count.get(p.id) ?? 0) === 0);
    const thisReserve = planned.reserve ?? { input: estimatedInput, output: 0 };
    if (this.sent + 1 + remaining.length > this.ceilings.providerAttempts) return `provider-attempt ceiling (${this.ceilings.providerAttempts}) cannot cover this call and the ${remaining.length} remaining planned step(s)`;
    const needIn = this.inputSpent + estimatedInput + remaining.reduce((a, p) => a + (p.reserve?.input ?? 0), 0);
    if (needIn > this.ceilings.inputTokens) return `input-token ceiling (${this.ceilings.inputTokens}) cannot cover this call (${estimatedInput}) plus the remaining planned steps (${needIn - this.inputSpent - estimatedInput}), ${this.inputSpent} already spent`;
    const needOut = this.outputSpent + thisReserve.output + remaining.reduce((a, p) => a + (p.reserve?.output ?? 0), 0);
    if (this.outputSpent >= this.ceilings.outputTokens || needOut > this.ceilings.outputTokens) return `output-token ceiling (${this.ceilings.outputTokens}) cannot cover this call and the remaining planned steps (${needOut} needed incl. ${this.outputSpent} spent)`;
    return null;
  }
  note(step: string) { this.count.set(step, (this.count.get(step) ?? 0) + 1); }
}

const emptyUsage = (p: StudioProvider): Usage => ({ provider: p.name, model: p.model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "not sent" });

/** Wraps the ONE provider (no router, no fallback) for one plan step. A call outside the plan or past a ceiling is refused before anything is sent. */
export function guardedStep(inner: StudioProvider, ledger: RunLedger, step: string, opts: { allowedProvider?: string; allowedModel?: string } = {}): StudioProvider {
  const wantP = opts.allowedProvider ?? FIXED.provider, wantM = opts.allowedModel ?? FIXED.model;
  return {
    name: inner.name, model: inner.model,
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const chars = req.system.length + req.prompt.length;
      const est = codexInputTokens(chars);
      const base = { n: ledger.attempts.length + 1, step, promptChars: chars, estimatedInput: est };
      const refuse = (why: string): GenerateResult<T> => {
        ledger.attempts.push({ ...base, ok: false, error: why, refused: true, requestedModel: null, servedModel: null, modelVerified: null, effort: null, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0, latencyMs: 0 });
        return { ok: false, error: why, usage: emptyUsage(inner) } as GenerateResult<T>;
      };
      if (inner.name !== wantP || inner.model !== wantM) return refuse(`only ${wantP}/${wantM} may be used (got ${inner.name}/${inner.model}); no fallback`);
      const why = ledger.check(step, est);
      if (why) return refuse(why);
      ledger.note(step);
      const r = await inner.generate(req);
      const u = r.usage as Usage & Record<string, unknown>;
      ledger.attempts.push({ ...base, ok: r.ok, error: r.ok ? null : r.error.slice(0, 300), refused: false, requestedModel: (u.requestedModel as string) ?? null, servedModel: (u.servedModel as string) ?? null, modelVerified: (u.modelVerified as boolean) ?? null, effort: (u.effort as string) ?? null, inputTokens: r.usage.inputTokens, cachedInputTokens: r.usage.cachedInputTokens ?? 0, outputTokens: r.usage.outputTokens, reasoningTokens: r.usage.reasoningTokens ?? 0, latencyMs: r.usage.latencyMs ?? 0 });
      return r;
    },
  };
}

// ---------------------------------------------------------------------------
// Response journal: every raw provider response is on disk before anything downstream can fail
// ---------------------------------------------------------------------------

/** Writes via a temporary file and rename, so a crash never leaves a half-written artifact. */
export function writeAtomic(file: string, data: string | Uint8Array): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, data); renameSync(tmp, file);
}
export const sha256 = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");

/**
 * Identity of one provider request: exact system text, prompt, JSON schema sent, provider, model and effort. A journaled
 * response is reusable only for the identical request; any change to evidence, job, prompt, schema or model changes the hash.
 */
export function requestHash(req: Pick<GenerateRequest<unknown>, "system" | "prompt" | "schema">, id: { provider: string; model: string; effort?: string | null }): string {
  return sha256(JSON.stringify({ v: 1, provider: id.provider, model: id.model, effort: id.effort ?? null, system: req.system, prompt: req.prompt, schema: cliJsonSchema(req.schema) }));
}

export interface JournalEntry {
  step: string; requestHash: string; receivedAt: string; ok: boolean; error: string | null; normalized: boolean;
  /** Unparsed provider output; null when the provider exposed none (e.g. refused before sending). */ raw: string | null; rawSha256: string | null;
  usage: Pick<Usage, "provider" | "model" | "inputTokens" | "outputTokens" | "latencyMs" | "cachedInputTokens" | "reasoningTokens"> & { effort?: string | null; servedModel?: string | null };
}
export class ResponseJournal {
  constructor(readonly dir: string) { mkdirSync(dir, { recursive: true }); }
  record(e: JournalEntry): string {
    const file = path.join(this.dir, `${e.receivedAt.replace(/[:.]/g, "-")}-${e.step.replace(/[^\w-]+/g, "_")}-${e.requestHash.slice(0, 12)}.json`);
    writeAtomic(file, JSON.stringify(e, null, 1)); return file;
  }
  entries(): JournalEntry[] {
    if (!existsSync(this.dir)) return [];
    return readdirSync(this.dir).filter((f) => f.endsWith(".json")).sort().flatMap((f) => { try { return [JSON.parse(readFileSync(path.join(this.dir, f), "utf8")) as JournalEntry]; } catch { return []; } });
  }
  /** Newest entry with a raw response whose bytes still match their recorded hash. */
  find(hash: string): JournalEntry | null {
    return this.entries().filter((e) => e.requestHash === hash && e.raw !== null && e.rawSha256 === sha256(e.raw)).at(-1) ?? null;
  }
}

/**
 * Wraps one plan step. A request whose exact hash is journaled is answered from the journal (0 calls, no ledger
 * attempt; the saved text is re-validated with today's schema and normalizer). Otherwise the call goes through
 * `live` (normally `guardedStep`, so the ledger still enforces the plan) and its raw output, valid or not, is journaled
 * immediately. `live: null` = offline replay: anything not journaled is refused, never sent.
 */
export function journaledStep(live: StudioProvider | null, journal: ResponseJournal, step: string, id: { provider: string; model: string; effort?: string | null }, onReplay?: (e: JournalEntry) => void): StudioProvider {
  return {
    name: (live?.name ?? id.provider) as StudioProvider["name"], model: live?.model ?? id.model,
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const hash = requestHash(req as GenerateRequest<unknown>, id);
      const saved = journal.find(hash);
      const zero: Usage = { provider: id.provider as Usage["provider"], model: id.model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: saved ? `replayed from journal (${saved.receivedAt}); no call` : "offline: not sent" };
      if (saved) {
        onReplay?.(saved);
        let json: unknown = null; try { json = JSON.parse(saved.raw!); } catch { /* invalid JSON stays invalid */ }
        const { parsed, normalized } = parseStructured(req, json);
        if (!parsed.success) return { ok: false, error: `journaled response for "${step}" is still invalid (${parsed.error.issues[0]?.path.join(".") ?? "root"}: ${parsed.error.issues[0]?.message ?? ""}); not resent`, usage: zero, raw: saved.raw };
        return { ok: true, value: parsed.data, usage: zero, raw: saved.raw, normalized };
      }
      if (!live) return { ok: false, error: `offline replay: no journaled response for "${step}" (request ${hash.slice(0, 12)}); not sent`, usage: zero };
      const r = await live.generate(req);
      const u = r.usage as Usage & { effort?: string | null; servedModel?: string | null };
      if (u.costNote !== "not sent") {
        const raw = r.raw ?? null;
        journal.record({ step, requestHash: hash, receivedAt: new Date().toISOString(), ok: r.ok, error: r.ok ? null : r.error, normalized: r.ok ? !!r.normalized : false, raw, rawSha256: raw === null ? null : sha256(raw),
          usage: { provider: u.provider, model: u.model, inputTokens: u.inputTokens, outputTokens: u.outputTokens, latencyMs: u.latencyMs, cachedInputTokens: u.cachedInputTokens, reasoningTokens: u.reasoningTokens, effort: u.effort ?? null, servedModel: u.servedModel ?? null } });
      }
      return r;
    },
  };
}

/** A provider that records the prompt and returns a failure without any model call (used for planning and dry runs). */
/**
 * Offline only: returns the step's journaled response even when today's request differs from the journaled one (e.g. the
 * prompt's requirement relations changed after a matching fix). Never sends. `onReplay` receives the stale/current hashes so
 * the report can state the request was not byte-identical. Use only with pinned inputs that keep the response's ids valid.
 */
export function staleReplayStep(journal: ResponseJournal, step: string, id: { provider: string; model: string; effort?: string | null }, onReplay?: (e: JournalEntry, currentHash: string) => void): StudioProvider {
  return {
    name: id.provider as StudioProvider["name"], model: id.model,
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const hash = requestHash(req as GenerateRequest<unknown>, id);
      const saved = journal.find(hash) ?? journal.entries().find((e) => e.step === step && e.ok && e.raw);
      const zero: Usage = { provider: id.provider as Usage["provider"], model: id.model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: saved ? `stale replay of journaled "${step}" (${saved.receivedAt}); no call` : "offline: not sent" };
      if (!saved) return { ok: false, error: `offline replay: no journaled response for "${step}"; not sent`, usage: zero };
      onReplay?.(saved, hash);
      let json: unknown = null; try { json = JSON.parse(saved.raw!); } catch { /* invalid JSON stays invalid */ }
      const { parsed, normalized } = parseStructured(req, json);
      if (!parsed.success) return { ok: false, error: `journaled response for "${step}" does not fit today's schema; not resent`, usage: zero, raw: saved.raw };
      return { ok: true, value: parsed.data, usage: zero, raw: saved.raw, normalized };
    },
  };
}

export function recordingProvider(onCall: (req: { system: string; prompt: string }) => void, identity: { name: string; model: string } = { name: FIXED.provider, model: FIXED.model }): StudioProvider {
  return {
    name: identity.name as StudioProvider["name"], model: identity.model,
    async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      onCall({ system: req.system, prompt: req.prompt });
      return { ok: false, error: "dry run: no model call was made", usage: { ...emptyUsage({ name: identity.name as StudioProvider["name"], model: identity.model } as StudioProvider) } } as GenerateResult<T>;
    },
  };
}

// ---------------------------------------------------------------------------
// Rubric and mandatory gates (human review)
// ---------------------------------------------------------------------------

export const RUBRIC = [
  { id: "relevance", label: "Job-specific relevance", weight: 0.25 },
  { id: "depth", label: "Technical depth", weight: 0.20 },
  { id: "impact", label: "Accomplishments and impact", weight: 0.20 },
  { id: "writing", label: "Writing quality", weight: 0.15 },
  { id: "selection", label: "Content selection", weight: 0.10 },
  { id: "presentation", label: "Presentation and layout", weight: 0.10 },
] as const;
export type RubricId = (typeof RUBRIC)[number]["id"];
export const GATES = [
  { id: "factual", label: "Factual accuracy: every claim is true of the owner" },
  { id: "ownership", label: "Ownership: nothing claims more than the owner did" },
  { id: "confidentiality", label: "Confidentiality: nothing the owner marked confidential or redacted" },
  { id: "rendering", label: "Valid rendering: one page, parses, no clipped or garbled text" },
] as const;
export type GateId = (typeof GATES)[number]["id"];

/** Weighted rubric score on 0–100 from 1–5 ratings. A failed gate makes the résumé ineligible (score null), it is never averaged away. */
export function rubricScore(ratings: Record<RubricId, number>, gates: Record<GateId, boolean>): { score: number | null; failedGates: GateId[] } {
  const failedGates = GATES.filter((g) => !gates[g.id]).map((g) => g.id);
  if (failedGates.length) return { score: null, failedGates };
  const raw = RUBRIC.reduce((s, r) => s + r.weight * Math.min(5, Math.max(1, ratings[r.id])), 0);
  return { score: Math.round(((raw - 1) / 4) * 1000) / 10, failedGates };
}

// ---------------------------------------------------------------------------
// Blind review packets
// ---------------------------------------------------------------------------

/** Deterministic seeded permutation (the order is fixed by the run, recorded only in the key). */
export function seededOrder<T>(items: readonly T[], seed: string): T[] {
  const keyed = items.map((x, i) => ({ x, k: createHash("sha256").update(`${seed}|${i}`).digest("hex") }));
  return keyed.sort((a, b) => a.k.localeCompare(b.k)).map((y) => y.x);
}
const LETTERS = ["Résumé 1", "Résumé 2", "Résumé 3", "Résumé 4"] as const;

export interface BlindArm { arm: ArmId; content: ResumeContent }
export interface BlindPacket { code: string; text: string; /** Rendered PDF file name inside the packet folder (filled by the caller). */ pdf: string | null }

/** Packet text carries only the résumé: no arm, composer, evidence lane, provenance, score, diagnostic or model name. */
export function blindPackets(arms: readonly BlindArm[], seed: string): { packets: BlindPacket[]; key: Record<string, ArmId> } {
  const order = seededOrder(arms, seed);
  const key: Record<string, ArmId> = {};
  const packets = order.map((a, i) => { const code = LETTERS[i]; key[code] = a.arm; return { code, text: resumeText(a.content), pdf: null }; });
  return { packets, key };
}

/** Vocabulary of the experiment (composer, model, evidence lane, scoring) that suggests an arm when it appears in a packet. */
export const LEAK_PATTERNS = [/\bM1[45]\b/i, /\bm14b\b/i, /\bM15\b/i, /\bCodex\b/i, /\bGPT-?\d/i, /\bSol\b/, /\bLuna\b/, /\bgithub[- ]derived\b/i, /\bstructured (evidence|details?|lane|projection)\b/i, /\blegacy (evidence|lane|bank|composer)\b/i, /\barm [A-D]\b/i, /\bscore\b/i, /\bATS\b/, /\bprovenance\b/i];
const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ");
/**
 * Leak check for a packet built from the résumé's own fields (`resumeText`: header, sections, entries, bullets, skills, awards;
 * never diagnostics, provenance, bank keys or file metadata). A pattern match counts as a leak only when the matched words do
 * not occur in the owner's own source evidence: "GPT-4" in the Fridge project or "legacy systems" in a bullet is résumé content,
 * not an arm identity. Exact run tokens (plan hash, fingerprints, evidence hashes, bank keys, arm labels) are always leaks.
 * Without `sourceText` every pattern match counts (the strict, previous behaviour).
 */
export function packetLeaks(text: string, opts: { sourceText?: string; runTokens?: readonly string[] } = {}): string[] {
  const t = norm(text), src = opts.sourceText !== undefined ? norm(opts.sourceText) : null;
  const out: string[] = [];
  for (const re of LEAK_PATTERNS) {
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
    const hits = [...text.matchAll(g)].map((m) => m[0]);
    const unexplained = hits.filter((h) => src === null || !src.includes(norm(h)));
    if (unexplained.length) out.push(`${re.source} (${[...new Set(unexplained)].slice(0, 3).join(", ")})`);
  }
  for (const tok of opts.runTokens ?? []) if (tok.trim().length >= 4 && t.includes(norm(tok))) out.push(`run token "${tok}"`);
  return out;
}
/** Strict check without source evidence (kept for callers that have none). */
export const leaksIn = (text: string): string[] => packetLeaks(text).map((l) => l.replace(/ \(.*\)$/, ""));

/** All text the owner supplied for this candidate (the evidence the résumé may legitimately repeat). */
export function evidenceSourceText(e: Evidence): string {
  return [
    e.header.name, e.header.headline, e.summary,
    ...e.experiences.flatMap((x) => [x.title, x.organization, x.location, x.technologies, ...x.accomplishments.flatMap((a) => [a.text, a.structured ? JSON.stringify(a.structured) : ""])]),
    ...e.skills.flatMap((s) => [s.name, s.category]), ...e.awards.map((a) => a.text),
  ].filter((x): x is string => typeof x === "string" && x.length > 0).join("\n");
}

/** Persists one arm the moment it exists, independently of every other arm and of packet preparation. Returns the files written. */
export function writeArmArtifacts(dir: string, arm: string, a: { fingerprint: Record<string, unknown>; files: Record<string, string | Uint8Array | object> }): string[] {
  const base = path.join(dir, "arms", arm.replace("′", "p"));
  const out: string[] = [];
  for (const [name, v] of Object.entries(a.files)) {
    const f = path.join(base, name);
    writeAtomic(f, typeof v === "string" || v instanceof Uint8Array ? v : JSON.stringify(v, null, 1)); out.push(f);
  }
  const f = path.join(base, "fingerprint.json"); writeAtomic(f, JSON.stringify(a.fingerprint, null, 1)); out.push(f);
  return out;
}

export interface PacketArm { arm: string; content: ResumeContent; sourceText: string }
/**
 * Blind packets from already-persisted arms. Never throws for a leak: a leaking packet is withheld (kept outside the packet
 * folder with its reasons) and the others are still written. The key is written last and lists withheld codes.
 */
export async function writeBlindPackets(input: { dir: string; arms: readonly PacketArm[]; seed: string; runTokens: readonly string[]; renderPdf?: (c: ResumeContent) => Promise<Uint8Array> }): Promise<{ key: Record<string, string>; written: string[]; withheld: Record<string, string[]> }> {
  const order = seededOrder(input.arms, input.seed);
  const key: Record<string, string> = {}; const written: string[] = []; const withheld: Record<string, string[]> = {};
  for (const [n, a] of order.entries()) {
    const code = `R${n + 1}`; key[code] = a.arm;
    const text = resumeText(a.content);
    const leaks = packetLeaks(text, { sourceText: a.sourceText, runTokens: input.runTokens });
    if (leaks.length) { withheld[code] = leaks; writeAtomic(path.join(input.dir, "withheld", `${code}.md`), text); continue; }
    writeAtomic(path.join(input.dir, "packets", `${code}.md`), text); written.push(code);
    if (input.renderPdf) {
      try { writeAtomic(path.join(input.dir, "packets", `${code}.pdf`), await input.renderPdf(a.content)); }
      catch (e) { withheld[code] = [`PDF render failed: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`]; }
    }
  }
  if (written.length) writeAtomic(path.join(input.dir, "packets", "REVIEW_FORM.md"), reviewForm(written));
  writeAtomic(path.join(input.dir, "key", "blind-key.json"), JSON.stringify({ NOTE: "Do not open until you have read every résumé.", key, withheld }, null, 1));
  return { key, written, withheld };
}

export function reviewForm(codes: readonly string[]): string {
  const rows = RUBRIC.map((r) => `| ${r.label} (${Math.round(r.weight * 100)}%) | ${codes.map(() => "").join(" | ")} |`).join("\n");
  const gates = GATES.map((g) => `| ${g.label} | ${codes.map(() => "").join(" | ")} |`).join("\n");
  const head = `| | ${codes.join(" | ")} |\n|---|${codes.map(() => "---").join("|")}|`;
  return `# Blind review form\n\nRate each résumé 1 (poor) to 5 (excellent) for the posting. Fill the gates first: a failed gate disqualifies a résumé regardless of its ratings. Do not open the key file until all forms are complete. ATS scores are NOT part of this form.\n\n## Mandatory gates (true = pass)\n\n${head}\n${gates}\n\n## Ratings (1-5)\n\n${head}\n${rows}\n\nWhich résumé would you send? ______   Any unsupported or overstated claim (quote it): ______\n`;
}

// ---------------------------------------------------------------------------
// Diagnostics (deterministic, from the produced résumé)
// ---------------------------------------------------------------------------

export interface ArmDiagnostics {
  arm: ArmId;
  entries: { title: string; section: string; bullets: number }[];
  accomplishments: { retained: string[]; discarded: { id: string; text: string; reason: string }[] };
  technicalDetails: { preserved: number; lost: number; lostSamples: string[] };
  metrics: { preserved: string[]; lost: string[] };
  skills: string[];
  provenance: { legacy: number; structuredEnriched: number; githubDerived: number; unknown: number; byBullet: { text: string; lane: string; sources: string[] }[] };
  pages: number | null; fill: number | null;
  composition: { status: string | null; chosen: string | null; candidates: number | null; rejected: number | null; bankCached: boolean | null; bankSource: string | null } | null;
  tokens: { calls: number; input: number; output: number; reasoning: number; refused: number };
}

const laneOf = (u: EvidenceUnit | undefined): "legacy" | "structuredEnriched" | "githubDerived" | "unknown" => {
  if (!u) return "unknown";
  const st = asStructured(u.structured);
  if (!st) return "legacy";
  return st.origin === "ai_extracted" || st.origin === "github_deterministic" ? "githubDerived" : "structuredEnriched";
};

export function diagnoseArm(input: {
  arm: ArmId; evidence: Evidence; content: ResumeContent; pages: number | null; fill: number | null;
  composition?: { status: string | null; chosen: string | null; candidates: number | null; rejected: number | null; bankCached: boolean | null; bankSource: string | null; omitted?: { id: string; text: string; reason: string }[] } | null;
  attempts?: readonly AttemptRecord[];
}): ArmDiagnostics {
  const units = evidenceUnits(input.evidence);
  const byId = new Map(units.map((u) => [u.id, u]));
  const used = new Set<string>();
  const prov = { legacy: 0, structuredEnriched: 0, githubDerived: 0, unknown: 0, byBullet: [] as ArmDiagnostics["provenance"]["byBullet"] };
  let preserved = 0, lost = 0; const lostSamples: string[] = []; const mPreserved: string[] = []; const mLost: string[] = [];
  for (const e of input.content.entries) for (const b of e.bullets) {
    for (const s of b.sourceIds) used.add(s);
    const lanes = b.sourceIds.map((s) => laneOf(byId.get(s)));
    const lane = lanes.includes("githubDerived") ? "githubDerived" : lanes.includes("structuredEnriched") ? "structuredEnriched" : lanes.includes("legacy") ? "legacy" : "unknown";
    prov[lane]++; prov.byBullet.push({ text: b.text, lane, sources: b.sourceIds });
    for (const s of new Set(b.sourceIds)) for (const f of byId.get(s)?.facts ?? []) {
      if (f.kind === "core") continue;
      const ok = preservesFact(b.text, f);
      if (f.kind === "metric") (ok ? mPreserved : mLost).push(f.text);
      if (ok) preserved++; else { lost++; if (lostSamples.length < 12) lostSamples.push(`${f.kind}: ${f.text} (in "${b.text.slice(0, 40)}…")`); }
    }
  }
  const retained = [...used].filter((id) => byId.has(id));
  const reasons = new Map((input.composition?.omitted ?? []).map((o) => [o.id, o.reason]));
  const discarded = units.filter((u) => !used.has(u.id)).map((u) => ({ id: u.id, text: u.text, reason: !u.eligible ? `ineligible: ${u.ineligibleReason}` : reasons.get(u.id) ?? "not selected" }));
  const sent = (input.attempts ?? []).filter((a) => !a.refused);
  return {
    arm: input.arm,
    entries: input.content.entries.filter((e) => e.section !== "education").map((e) => ({ title: e.title, section: e.section, bullets: e.bullets.length })),
    accomplishments: { retained, discarded },
    technicalDetails: { preserved, lost, lostSamples },
    metrics: { preserved: mPreserved, lost: mLost },
    skills: input.content.skills.flatMap((g) => g.items),
    provenance: prov, pages: input.pages, fill: input.fill,
    composition: input.composition ? { status: input.composition.status, chosen: input.composition.chosen, candidates: input.composition.candidates, rejected: input.composition.rejected, bankCached: input.composition.bankCached, bankSource: input.composition.bankSource } : null,
    tokens: { calls: sent.length, input: sent.reduce((s, a) => s + a.inputTokens, 0), output: sent.reduce((s, a) => s + a.outputTokens, 0), reasoning: sent.reduce((s, a) => s + a.reasoningTokens, 0), refused: (input.attempts ?? []).filter((a) => a.refused).length },
  };
}
