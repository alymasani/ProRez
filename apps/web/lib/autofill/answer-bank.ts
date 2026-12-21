/**
 * M20 Answer Bank service. Owner-confirmed answers only become fill values; every change appends a revision.
 * Deterministic: intent and facets come from `intents.ts`; sensitivity is detected from the question and can only be
 * raised, never lowered, by the caller. No embeddings, no model (C1 evaluates semantic matching separately).
 */
import { contradictMappings } from "./semantic/knowledge";
import type { AnswerBankEntry, Prisma, PrismaClient } from "../generated/prisma/client";
import { employerKey, extractFacets, matchIntent, normalizeQuestion, sensitiveCategory, type Intent } from "./intents";
import { PROFILE_INTENTS } from "./intents";
import type { FieldDescriptor } from "./protocol";

type Db = PrismaClient | Prisma.TransactionClient;
export type Scope = "global" | "employer" | "job";

export interface SaveAnswerInput {
  question: string;
  answer: string | boolean;
  scope: Scope;
  company?: string | null;
  jobId?: string | null;
  options?: string[];
  /** Confirmation is an explicit owner act; drafts (AI or unconfirmed) are stored with confirm: false. */
  confirm: boolean;
  source?: "owner" | "ai_draft" | "imported";
  expiresAt?: Date | null;
  provenance?: Record<string, unknown>;
  actor?: string;
}

function probe(question: string, options: string[] = []): FieldDescriptor {
  return { id: "f0", control: options.length ? "radio_group" : "text", label: question, labels: {}, name: null, domId: null, autocomplete: null, section: null, options: options.map((o) => ({ value: o, label: o })), required: false, maxLength: null, hasValue: false, currentValue: null, providerKey: null, repeat: null, accept: null };
}

export function classifyQuestion(question: string, company?: string | null, options: string[] = []) {
  const d = probe(question, options);
  const sensitive = sensitiveCategory(d);
  const m = matchIntent(d);
  // Profile facts stay in the profile; the Answer Bank only stores them as explicit overrides (custom intent).
  const intent: Intent | "custom" = !sensitive && m.intent && !PROFILE_INTENTS.has(m.intent) ? m.intent : "custom";
  return { normalized: normalizeQuestion(question, company), facets: extractFacets(question), sensitivity: sensitive ? "sensitive" as const : "none" as const, sensitiveCategory: sensitive, intent };
}

const snapshot = (e: AnswerBankEntry) => ({ intent: e.intent, question: e.questionOriginal, answerType: e.answerType, answer: e.answer, status: e.status, scope: e.scope, employerKey: e.employerKey, jobId: e.jobId, jurisdiction: e.jurisdiction, temporal: e.temporal, polarity: e.polarity, sensitivity: e.sensitivity, confirmedAt: e.confirmedAt, expiresAt: e.expiresAt, source: e.source });

async function revise(db: Db, e: AnswerBankEntry, change: string, actor = "owner") {
  await db.answerBankRevision.create({ data: { entryId: e.id, userId: e.userId, version: e.version, change, snapshot: snapshot(e) as object, actor } });
}

/** Creates or updates the owner's answer for this question in this scope (one live entry per question+scope+facets). */
export async function saveAnswer(db: PrismaClient, userId: string, input: SaveAnswerInput, now = new Date()): Promise<AnswerBankEntry> {
  const c = classifyQuestion(input.question, input.company, input.options);
  const scope = input.scope;
  const key = scope === "employer" ? employerKey(input.company ?? "") : null;
  if (scope === "employer" && !key) throw new Error("Employer scope needs the employer name.");
  if (scope === "job" && !input.jobId) throw new Error("Job scope needs the job.");
  // A question that names the employer is employer-specific: it can never be saved as a global answer.
  if (scope === "global" && c.normalized.includes("{employer}")) throw new Error("This question names the employer: save it for this employer or this job, not globally.");
  const answerType = typeof input.answer === "boolean" ? "boolean" : input.options?.length ? "choice" : "text";
  const data = {
    intent: c.intent, questionOriginal: input.question.slice(0, 500), questionNormalized: c.normalized, answerType, answer: { value: input.answer },
    status: input.confirm ? "confirmed" : "draft", source: input.source ?? "owner", sensitivity: c.sensitivity, scope, employerKey: key, jobId: scope === "job" ? input.jobId! : null,
    jurisdiction: c.facets.jurisdiction, temporal: c.facets.temporal, polarity: c.facets.polarity,
    confirmedAt: input.confirm ? now : null, expiresAt: input.expiresAt ?? null,
    provenance: { ...(input.provenance ?? {}), options: input.options?.slice(0, 50) ?? [] },
  };
  const saved = await db.$transaction(async (tx) => {
    const existing = await tx.answerBankEntry.findFirst({ where: { userId, questionNormalized: c.normalized, scope, employerKey: key, jobId: data.jobId, jurisdiction: c.facets.jurisdiction, temporal: c.facets.temporal, polarity: c.facets.polarity, status: { not: "retired" } } });
    if (existing) {
      const e = await tx.answerBankEntry.update({ where: { id: existing.id }, data: { ...data, version: existing.version + 1 } });
      await revise(tx, e, existing.status === "pending" ? "answered" : input.confirm ? (existing.status === "confirmed" ? "updated" : "confirmed") : "updated", input.actor);
      return e;
    }
    const e = await tx.answerBankEntry.create({ data: { userId, ...data } });
    await revise(tx, e, "created", input.actor);
    return e;
  });
  // A3: the owner's own confirmed answer for this question contradicts a non-owner mapping to a different field.
  if (input.confirm && (input.source ?? "owner") === "owner") await contradictMappings(db, userId, c.normalized, "owner saved their own answer for this question", now, c.intent !== "custom" ? c.intent : null).catch(() => 0);
  return saved;
}

/** Owner confirms (or reconfirms) a draft or an expiring answer, optionally with a new expiry. */
export async function confirmAnswer(db: PrismaClient, userId: string, id: string, expiresAt: Date | null, now = new Date()) {
  return db.$transaction(async (tx) => {
    const e = await tx.answerBankEntry.findFirst({ where: { id, userId } });
    if (!e || e.status === "retired" || e.answer == null) return null;
    const u = await tx.answerBankEntry.update({ where: { id }, data: { status: "confirmed", confirmedAt: now, expiresAt, version: e.version + 1 } });
    await revise(tx, u, e.status === "confirmed" ? "reconfirmed" : "confirmed");
    return u;
  });
}

/** Retire = delete for filling purposes; the history stays (audit). */
export async function retireAnswer(db: PrismaClient, userId: string, id: string) {
  return db.$transaction(async (tx) => {
    const e = await tx.answerBankEntry.findFirst({ where: { id, userId } });
    if (!e || e.status === "retired") return null;
    const u = await tx.answerBankEntry.update({ where: { id }, data: { status: "retired", version: e.version + 1 } });
    await revise(tx, u, "retired");
    return u;
  });
}

export async function listAnswers(db: PrismaClient, userId: string) {
  return db.answerBankEntry.findMany({ where: { userId, status: { not: "retired" } }, orderBy: [{ status: "asc" }, { updatedAt: "desc" }], take: 500 });
}
