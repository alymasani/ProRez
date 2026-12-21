/**
 * Resolver v2 field knowledge base: reusable "this question means canonical field X" mappings, per owner.
 *
 * A mapping never holds an answer value: values always come from profile facts, the Application Profile and the
 * Answer Bank. Mappings exist so a question identified once is not sent to a model again.
 *
 * Four separate facts are kept apart (A3):
 *   - semantic correctness    status `proposed` → `confirmed` (owner approved a package whose review DISPLAYED this
 *                             question with its proposed answer) or `verified` (explicit owner correction);
 *   - owner approval           `approvals` history: authorization id, snapshot hash/version, question and answer shown;
 *   - browser execution        `fillVerifiedCount` / `lastFillVerifiedAt` (a read-back proves the value was entered,
 *                             never that the field was interpreted correctly: it does NOT change the status);
 *   - contradiction            `contradictions`, status reason; an owner correction always wins.
 *
 * Statuses and precedence: `verified` and `rejected` (owner) > `confirmed` (approval) > `proposed` (AI). `disabled`
 * (owner) is ignored. A `proposed` mapping expires (`PROPOSED_TTL_DAYS`) and is ignored when the canonical vocabulary
 * changed, so an unreviewed AI answer can neither poison the base nor suppress future resolution permanently; the
 * same holds for an AI "no canonical field" answer (`NONE_TTL_DAYS`).
 *
 * Scope: `global`, `provider:<ats>` or `host:<hostname>`; the narrowest matching scope wins within a status rank.
 * Qualifiers (jurisdiction, temporal, polarity) are stored with the mapping and must equal the field's own facets.
 *
 * Storage: table `autofill_field_mappings` (migration `20270130000000_autofill_field_mappings`). Until that
 * migration is applied, reads return no mappings and writes are skipped (logged once), so the resolver keeps working.
 */
import { createHash } from "node:crypto";
import type { PrismaClient } from "../../generated/prisma/client";
import type { Facets, Intent } from "../intents";
import { CANONICAL_BY_ID, CANONICAL_FIELDS } from "./canonical";
import type { ControlClass, FieldContext } from "./context";

export type MappingStatus = "proposed" | "confirmed" | "verified" | "rejected" | "disabled";
export type MappingSource = "owner" | "ai" | "semantic";

export interface MappingQualifiers { jurisdiction: string | null; temporal: string | null; polarity: string }

export interface MappingApproval {
  authorizationId: string;
  packageId: string;
  snapshotVersion: number;
  integrityHash: string;
  channel: string;
  question: string;
  answer: string;
  at: string;
}

export interface FieldMapping {
  questionNormalized: string;
  controlClass: ControlClass;
  optionsSignature: string;
  /** Canonical id, or null for "not a canonical field" (owner rejected, or the AI found none). */
  canonicalId: string | null;
  status: MappingStatus;
  source: MappingSource;
  confidence: number;
  scope?: string;
  qualifiers?: MappingQualifiers;
  canonicalVersion?: string;
  expiresAt?: Date | null;
}

/** Minimum AI confidence for a mapping to fill. NOT calibrated against a live model yet (see RESOLVER_V2.md §6). */
export const AI_ACCEPT = 0.85;
export const PROPOSED_TTL_DAYS = 30;
export const NONE_TTL_DAYS = 14;
export const MAX_APPROVALS = 10;

/** Changes whenever canonical ids are added, removed or renamed: proposed mappings from an older vocabulary are re-evaluated. */
export const CANONICAL_VERSION = createHash("sha256").update(CANONICAL_FIELDS.map((c) => c.id).sort().join(",")).digest("hex").slice(0, 12);

export type KnowledgeHit =
  | { kind: "mapped"; intent: Intent; confidence: number; status: MappingStatus; source: MappingSource; scope: string }
  | { kind: "rejected" }
  /** The AI fallback recently found no canonical field for this exact question: do not ask it again yet. */
  | { kind: "none_cached" }
  | null;

export interface ScopeContext { provider?: string | null; host?: string | null }

const RANK: Record<MappingStatus, number> = { verified: 0, rejected: 0, confirmed: 1, proposed: 2, disabled: 9 };
const DAY = 86_400_000;

export const scopesFor = (s: ScopeContext): string[] => [s.host ? `host:${s.host.toLowerCase()}` : null, s.provider ? `provider:${s.provider.toLowerCase()}` : null, "global"].filter((x): x is string => !!x);

export const qualifiersOf = (f: Facets): MappingQualifiers => ({ jurisdiction: f.jurisdiction, temporal: f.temporal, polarity: f.polarity });
const sameQualifiers = (a: MappingQualifiers | undefined, f: Facets) => !a || (a.jurisdiction === f.jurisdiction && (a.temporal ?? null) === f.temporal && (a.polarity ?? "affirmative") === f.polarity);

export class FieldKnowledge {
  private all: FieldMapping[] = [];
  constructor(mappings: FieldMapping[] = [], private opts: { now?: Date; scope?: ScopeContext } = {}) {
    for (const m of mappings) this.add(m);
  }

  add(m: FieldMapping) {
    const k = (x: FieldMapping) => `${x.scope ?? "global"}|${x.questionNormalized}|${x.controlClass}|${x.optionsSignature}`;
    this.all = [...this.all.filter((x) => k(x) !== k(m)), m];
  }

  get size() { return this.all.length; }

  /** Whether a mapping may be used now (not disabled, not expired, not from an older canonical vocabulary). */
  private live(m: FieldMapping): boolean {
    const now = this.opts.now ?? new Date();
    if (m.status === "disabled") return false;
    if (m.status === "proposed") {
      if (m.expiresAt && m.expiresAt <= now) return false;
      if (m.canonicalVersion && m.canonicalVersion !== CANONICAL_VERSION) return false;
    }
    return true;
  }

  /**
   * Candidates: exact key (question + control class + options) in any applicable scope; a verified, confirmed or
   * rejected mapping for the same question and control class also applies when the options changed (the meaning did
   * not); proposed ones do not. Qualifiers must equal the field's facets. Best: status rank, then narrowest scope.
   */
  lookup(fc: FieldContext): KnowledgeHit {
    const scopes = scopesFor(this.opts.scope ?? {});
    const cands = this.all.filter((m) =>
      scopes.includes(m.scope ?? "global")
      && m.questionNormalized === fc.question && m.controlClass === fc.controlClass
      && (m.optionsSignature === fc.optionsSignature || m.status !== "proposed")
      && this.live(m) && sameQualifiers(m.qualifiers, fc.facets));
    cands.sort((a, b) => RANK[a.status] - RANK[b.status]
      || (a.optionsSignature === fc.optionsSignature ? 0 : 1) - (b.optionsSignature === fc.optionsSignature ? 0 : 1)
      || scopes.indexOf(a.scope ?? "global") - scopes.indexOf(b.scope ?? "global"));
    const hit = cands[0];
    if (!hit) return null;
    if (hit.status === "rejected") return { kind: "rejected" };
    if (!hit.canonicalId) return hit.status === "proposed" ? { kind: "none_cached" } : { kind: "rejected" };
    if (!CANONICAL_BY_ID.has(hit.canonicalId)) return null;
    if (hit.status === "proposed" && hit.confidence < AI_ACCEPT) return null;
    const confidence = hit.status === "proposed" ? hit.confidence : 1;
    return { kind: "mapped", intent: hit.canonicalId as Intent, confidence, status: hit.status, source: hit.source, scope: hit.scope ?? "global" };
  }
}

export function mappingFromContext(fc: FieldContext, canonicalId: string | null, status: MappingStatus, source: MappingSource, confidence: number, now = new Date()): FieldMapping {
  const ttl = canonicalId ? PROPOSED_TTL_DAYS : NONE_TTL_DAYS;
  return {
    questionNormalized: fc.question, controlClass: fc.controlClass, optionsSignature: fc.optionsSignature, canonicalId, status, source, confidence,
    scope: "global", qualifiers: qualifiersOf(fc.facets), canonicalVersion: CANONICAL_VERSION,
    expiresAt: status === "proposed" ? new Date(now.getTime() + ttl * DAY) : null,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Persistence (owner-scoped; narrow projections)
// ---------------------------------------------------------------------------------------------------------------

let warned = false;
function missingTable(e: unknown): boolean {
  const msg = String((e as { message?: unknown })?.message ?? e);
  const code = (e as { code?: unknown })?.code;
  const missing = code === "P2021" || code === "P2022" || /autofill_field_mappings.*(does not exist|not exist)|relation .*autofill_field_mappings/i.test(msg);
  if (missing && !warned) { warned = true; console.warn("[autofill] autofill_field_mappings is not migrated yet: field knowledge base disabled"); }
  return missing;
}

const SELECT = { questionNormalized: true, controlClass: true, optionsSignature: true, canonicalId: true, status: true, source: true, confidence: true, scope: true, qualifiers: true, canonicalVersion: true, expiresAt: true } as const;

type Row = { questionNormalized: string; controlClass: string; optionsSignature: string; canonicalId: string | null; status: string; source: string; confidence: number; scope: string; qualifiers: unknown; canonicalVersion: string; expiresAt: Date | null };
const fromRow = (r: Row): FieldMapping => ({
  ...r, controlClass: r.controlClass as ControlClass, status: r.status as MappingStatus, source: r.source as MappingSource,
  qualifiers: r.qualifiers && typeof r.qualifiers === "object" && "polarity" in (r.qualifiers as object) ? (r.qualifiers as MappingQualifiers) : undefined,
});

/** Owner's mappings for the questions in this scan (one query; empty when the table is not migrated). */
export async function loadKnowledge(db: PrismaClient, userId: string, questions: string[], opts: { now?: Date; scope?: ScopeContext } = {}): Promise<FieldKnowledge> {
  const qs = [...new Set(questions.filter(Boolean))].slice(0, 300);
  if (!qs.length) return new FieldKnowledge([], opts);
  try {
    const rows = await db.autofillFieldMapping.findMany({
      where: { userId, questionNormalized: { in: qs }, status: { not: "disabled" }, scope: { in: scopesFor(opts.scope ?? {}) } },
      select: SELECT,
      take: 1000,
    });
    return new FieldKnowledge(rows.map(fromRow), opts);
  } catch (e) {
    if (missingTable(e)) return new FieldKnowledge([], opts);
    throw e;
  }
}

const keyWhere = (userId: string, m: Pick<FieldMapping, "questionNormalized" | "controlClass" | "optionsSignature" | "scope">) => ({
  userId_scope_questionNormalized_controlClass_optionsSignature: { userId, scope: m.scope ?? "global", questionNormalized: m.questionNormalized.slice(0, 500), controlClass: m.controlClass, optionsSignature: m.optionsSignature },
});

/**
 * Upserts proposed (AI) mappings. Never touches an owner (`verified`/`rejected`/`disabled`) or approval-confirmed row:
 * a later AI opinion cannot overwrite a reviewed mapping. Returns the number written (0 when not migrated).
 */
export async function saveMappings(db: PrismaClient, userId: string, mappings: FieldMapping[], now = new Date()): Promise<number> {
  let written = 0;
  try {
    for (const m of mappings.slice(0, 100)) {
      const where = keyWhere(userId, m);
      const existing = await db.autofillFieldMapping.findUnique({ where, select: { status: true, expiresAt: true } });
      if (existing && existing.status !== "proposed" && m.status === "proposed") continue;
      const data = { canonicalId: m.canonicalId, status: m.status, source: m.source, confidence: m.confidence, qualifiers: (m.qualifiers ?? {}) as object, canonicalVersion: m.canonicalVersion ?? CANONICAL_VERSION, expiresAt: m.expiresAt ?? null, lastUsedAt: now };
      await db.autofillFieldMapping.upsert({
        where,
        create: { userId, scope: m.scope ?? "global", questionNormalized: m.questionNormalized.slice(0, 500), controlClass: m.controlClass, optionsSignature: m.optionsSignature, ...data },
        update: { ...data, hits: { increment: 1 }, version: { increment: 1 } },
      });
      written++;
    }
  } catch (e) {
    if (missingTable(e)) return written;
    throw e;
  }
  return written;
}

export type OwnerAction =
  | { action: "correct"; canonicalId: string }
  | { action: "reject" }
  | { action: "disable" }
  | { action: "enable" }
  | { action: "scope"; scope: string }
  | { action: "confirm" };

const SCOPE_RE = /^(global|provider:[a-z0-9_-]{2,40}|host:[a-z0-9.-]{3,200})$/;

/**
 * Owner decision on a mapping. Corrections and rejections take precedence over everything else and never expire;
 * "confirm" is an explicit owner promotion of a proposed mapping. Returns false when the mapping does not exist.
 */
export async function applyOwnerAction(db: PrismaClient, userId: string, id: string, a: OwnerAction, now = new Date()): Promise<{ ok: true } | { ok: false; message: string }> {
  const row = await db.autofillFieldMapping.findFirst({ where: { id, userId }, select: { id: true, status: true, canonicalId: true, scope: true, questionNormalized: true, controlClass: true, optionsSignature: true } });
  if (!row) return { ok: false, message: "Mapping not found." };
  const base = { lastUsedAt: now, version: { increment: 1 } };
  switch (a.action) {
    case "correct":
      if (!CANONICAL_BY_ID.has(a.canonicalId)) return { ok: false, message: "Unknown canonical field." };
      await db.autofillFieldMapping.update({ where: { id }, data: { ...base, canonicalId: a.canonicalId, status: "verified", source: "owner", confidence: 1, expiresAt: null, statusReason: "owner correction", contradictions: row.canonicalId && row.canonicalId !== a.canonicalId ? { increment: 1 } : undefined } });
      return { ok: true };
    case "reject":
      await db.autofillFieldMapping.update({ where: { id }, data: { ...base, canonicalId: null, status: "rejected", source: "owner", confidence: 1, expiresAt: null, statusReason: "owner rejected", contradictions: { increment: 1 } } });
      return { ok: true };
    case "disable":
      await db.autofillFieldMapping.update({ where: { id }, data: { ...base, status: "disabled", statusReason: "owner disabled" } });
      return { ok: true };
    case "enable":
      if (row.status !== "disabled") return { ok: true };
      await db.autofillFieldMapping.update({ where: { id }, data: { ...base, status: row.canonicalId ? "verified" : "rejected", source: "owner", confidence: 1, expiresAt: null, statusReason: "owner re-enabled" } });
      return { ok: true };
    case "confirm":
      if (!row.canonicalId || !CANONICAL_BY_ID.has(row.canonicalId)) return { ok: false, message: "Nothing to confirm: this mapping has no canonical field." };
      await db.autofillFieldMapping.update({ where: { id }, data: { ...base, status: "verified", source: "owner", confidence: 1, expiresAt: null, statusReason: "owner confirmed" } });
      return { ok: true };
    case "scope": {
      if (!SCOPE_RE.test(a.scope)) return { ok: false, message: "Scope must be global, provider:<ats> or host:<hostname>." };
      if (a.scope === row.scope) return { ok: true };
      const clash = await db.autofillFieldMapping.findUnique({ where: keyWhere(userId, { ...row, controlClass: row.controlClass as ControlClass, scope: a.scope }), select: { id: true } });
      if (clash) return { ok: false, message: "A mapping for this question already exists in that scope." };
      await db.autofillFieldMapping.update({ where: { id }, data: { ...base, scope: a.scope } });
      return { ok: true };
    }
  }
}

/** Owner correction by key (from a plan item): "this question is field X" (canonicalId) or "not a profile field" (null). */
export async function recordOwnerCorrection(db: PrismaClient, userId: string, input: { questionNormalized: string; controlClass: ControlClass; optionsSignature: string; canonicalId: string | null; scope?: string; qualifiers?: MappingQualifiers }, now = new Date()) {
  if (input.canonicalId !== null && !CANONICAL_BY_ID.has(input.canonicalId)) throw new Error("Unknown canonical field.");
  try {
    const where = keyWhere(userId, input);
    const data = { canonicalId: input.canonicalId, status: input.canonicalId ? "verified" : "rejected", source: "owner", confidence: 1, qualifiers: (input.qualifiers ?? {}) as object, canonicalVersion: CANONICAL_VERSION, expiresAt: null, statusReason: "owner correction", lastUsedAt: now };
    await db.autofillFieldMapping.upsert({ where, create: { userId, scope: input.scope ?? "global", questionNormalized: input.questionNormalized.slice(0, 500), controlClass: input.controlClass, optionsSignature: input.optionsSignature, ...data }, update: { ...data, version: { increment: 1 } } });
    return 1;
  } catch (e) {
    if (missingTable(e)) return 0;
    throw e;
  }
}

/**
 * A3: confirms proposed mappings ONLY for questions the owner saw, with their exact proposed answer, in the review of
 * the package they approved. Each confirmation appends the approval (authorization id, snapshot hash and version,
 * question, answer) to the mapping's history. Owner rows are untouched; an approval never creates a mapping.
 */
export async function confirmMappingsFromApproval(db: PrismaClient, userId: string, items: { mappingKey: string; canonicalId: string; question: string; answer: string }[], approval: Omit<MappingApproval, "question" | "answer">, now = new Date()): Promise<number> {
  let n = 0;
  try {
    for (const it of items.slice(0, 50)) {
      const k = parseMappingKey(it.mappingKey);
      if (!k) continue;
      const rows = await db.autofillFieldMapping.findMany({ where: { userId, questionNormalized: k.questionNormalized, controlClass: k.controlClass, optionsSignature: k.optionsSignature, canonicalId: it.canonicalId, status: { in: ["proposed", "confirmed"] } }, select: { id: true, approvals: true } });
      for (const r of rows) {
        const history = Array.isArray(r.approvals) ? (r.approvals as unknown as MappingApproval[]) : [];
        if (history.some((h) => h.authorizationId === approval.authorizationId)) continue;
        const next: MappingApproval[] = [...history, { ...approval, question: it.question.slice(0, 300), answer: it.answer.slice(0, 300) }].slice(-MAX_APPROVALS);
        await db.autofillFieldMapping.update({ where: { id: r.id }, data: { status: "confirmed", confidence: 1, expiresAt: null, statusReason: "confirmed by owner-approved application review", approvals: next as unknown as object, lastUsedAt: now, version: { increment: 1 } } });
        n++;
      }
    }
  } catch (e) {
    if (missingTable(e)) return n;
    throw e;
  }
  return n;
}

/** Execution evidence only: a read-back-verified fill. Never changes a mapping's status. */
export async function recordMappingExecution(db: PrismaClient, userId: string, keys: { questionNormalized: string; controlClass: string; optionsSignature: string }[], now = new Date()): Promise<number> {
  let n = 0;
  try {
    for (const k of keys.slice(0, 100)) {
      const r = await db.autofillFieldMapping.updateMany({ where: { userId, questionNormalized: k.questionNormalized, controlClass: k.controlClass, optionsSignature: k.optionsSignature, canonicalId: { not: null } }, data: { fillVerifiedCount: { increment: 1 }, lastFillVerifiedAt: now } });
      n += r.count;
    }
  } catch (e) {
    if (missingTable(e)) return n;
    throw e;
  }
  return n;
}

/**
 * Contradiction: the owner supplied their own answer for a question a non-owner mapping covered (Answer Bank save,
 * "needs improvement" on a reviewed answer). Proposed/confirmed mappings for it go back to an expired proposed state
 * so they are re-evaluated rather than reused.
 */
export async function contradictMappings(db: PrismaClient, userId: string, questionNormalized: string, reason: string, now = new Date(), keepCanonical?: string | null): Promise<number> {
  try {
    const r = await db.autofillFieldMapping.updateMany({ where: { userId, questionNormalized, status: { in: ["proposed", "confirmed"] }, ...(keepCanonical ? { NOT: { canonicalId: keepCanonical } } : {}) }, data: { status: "proposed", expiresAt: now, statusReason: reason.slice(0, 200), contradictions: { increment: 1 } } });
    return r.count;
  } catch (e) {
    if (missingTable(e)) return 0;
    throw e;
  }
}

export function parseMappingKey(key: string): { questionNormalized: string; controlClass: string; optionsSignature: string } | null {
  const parts = key.split("|");
  if (parts.length !== 3) return null;
  return { questionNormalized: parts[0], controlClass: parts[1], optionsSignature: parts[2] };
}

/** Owner-facing listing for the mappings page (narrow projection, newest first). */
export async function listMappings(db: PrismaClient, userId: string, take = 200) {
  try {
    return await db.autofillFieldMapping.findMany({
      where: { userId },
      orderBy: [{ updatedAt: "desc" }],
      take: Math.min(Math.max(take, 1), 500),
      select: { id: true, questionNormalized: true, controlClass: true, canonicalId: true, status: true, source: true, confidence: true, scope: true, qualifiers: true, hits: true, fillVerifiedCount: true, contradictions: true, approvals: true, statusReason: true, expiresAt: true, version: true, updatedAt: true },
    });
  } catch (e) {
    if (missingTable(e)) return null;
    throw e;
  }
}
