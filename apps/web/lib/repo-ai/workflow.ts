/**
 * Owner-facing repository workflow (M16H): link, configure, consent, budget, index, analyse, cancel, retry, disconnect, and the
 * read models the Master Profile pages render. PostgreSQL adapter: NOT YET EXECUTED against a database (type-checked only).
 * Credentials never leave the server: connections are described by name only, and discovery runs in a server action.
 * Everything defaults to off: a linked repository has no AI grant, undecided disclosure, no sync interval, no budget.
 */
import { Prisma, type PrismaClient } from "../generated/prisma/client";
import { LOCAL_ANALYSIS, grantAnalysis } from "../github/consent";
import type { RepoInfo } from "../github/client";
import { requestCancelSync, enqueueRepositorySync } from "../repo-index/prisma-store";
import { safeRepoPath } from "../repo-index/classify";
import { enqueueRepositoryAnalysis } from "./store";
import { invalidateAnalysisCache, revokeProviderConsent } from "./service";
import { historicalClass, QUALITY_LABELS, type QualityLabel } from "./lifecycle";
import type { ContributionSnapshot } from "./lifecycle";
import { markEvidenceMutated } from "../cache/evidence-cache";

const json = (v: unknown) => v as Prisma.InputJsonValue;
export const PROVIDERS = ["gemini", "openai", "codex", "claude"] as const;
export type ProviderChoice = (typeof PROVIDERS)[number];

/** What the owner is told before granting a provider. Shown verbatim in the interface; kept here so tests pin the wording's claims. */
export const TRANSMISSION_NOTICE = [
  "If you authorise a provider, ProRez sends it excerpts of this repository: up to 10 selected source, test, config and documentation files per subsystem (about 48 KB), plus the repository README and result documents.",
  "Files that look like secrets, environment files, generated, vendored and binary files are never selected; lines matching credential patterns are replaced before sending. Nothing is sent until you press Analyse, with a budget you set.",
  "Hosted providers receive and may log what you send; the Gemini free tier may use prompts to improve Google products. Revoking a provider stops future sends and discards its cached results, but cannot recall what it already received.",
  "Public and private repositories are treated the same: no grant, no transmission. Local deterministic indexing never contacts an AI provider.",
].join(" ");

export interface LinkInput { userId: string; connection: string; info: RepoInfo & { githubRepoId?: number }; experienceId: string | null }
export async function linkRepository(db: PrismaClient, input: LinkInput): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  if (input.experienceId) {
    const exp = await db.experience.findFirst({ where: { id: input.experienceId, userId: input.userId }, select: { id: true } });
    if (!exp) return { ok: false, error: "That project or experience was not found." };
  }
  const gh = BigInt(input.info.id);
  const existing = await db.repository.findFirst({ where: { userId: input.userId, githubRepoId: gh }, select: { id: true, status: true } });
  if (existing) {
    // Re-linking a disconnected repository restores the link but NEVER restores consent: it was cleared on disconnect.
    await db.repository.updateMany({ where: { id: existing.id, userId: input.userId }, data: { status: "linked", experienceId: input.experienceId, connection: input.connection, owner: input.info.owner, name: input.info.name, visibility: input.info.visibility, isFork: input.info.isFork, isArchived: input.info.isArchived, defaultBranch: input.info.defaultBranch } });
    return { ok: true, id: existing.id };
  }
  const r = await db.repository.create({ data: { userId: input.userId, connection: input.connection, githubRepoId: gh, owner: input.info.owner, name: input.info.name, visibility: input.info.visibility, isFork: input.info.isFork, isArchived: input.info.isArchived, defaultBranch: input.info.defaultBranch, selectedBranch: input.info.defaultBranch, experienceId: input.experienceId } });
  await db.evidenceEvent.create({ data: { userId: input.userId, entityType: "repository", entityId: r.id, action: "linked", actor: "owner", diff: json({ repo: `${input.info.owner}/${input.info.name}`, visibility: input.info.visibility }) } });
  return { ok: true, id: r.id };
}

const BRANCH = /^[A-Za-z0-9._\-/]{1,120}$/;
/** Exclusion globs are owner input only; repository content never adds to them. Unsafe or absurd patterns are refused. */
export function parseGlobs(raw: string): { ok: true; globs: string[] } | { ok: false; error: string } {
  const globs = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (globs.length > 100) return { ok: false, error: "At most 100 patterns." };
  for (const g of globs) if (g.length > 200 || g.includes("\0") || g.includes("\\") || g.split("/").includes("..") || g.startsWith("/")) return { ok: false, error: `Pattern not allowed: ${g.slice(0, 60)}` };
  return { ok: true, globs };
}
/**
 * Owner subsystem map: `name: glob, glob` per line (or a JSON object of name -> globs). Owner input only; repository content never
 * adds to it. When globs overlap the most specific one wins, independent of line order (see repo-index/subsystems.ts).
 */
export const SUBSYSTEM_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._()/-]{0,59}$/;
export function parseSubsystemMap(raw: string): { ok: true; map: Record<string, string[]> } | { ok: false; error: string } {
  const text = raw.trim();
  if (!text) return { ok: true, map: {} };
  const entries: [string, string[]][] = [];
  if (text.startsWith("{")) {
    let obj: unknown;
    try { obj = JSON.parse(text); } catch { return { ok: false, error: "The subsystem map is not valid JSON." }; }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return { ok: false, error: "The subsystem map must be an object of name to patterns." };
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) { if (!Array.isArray(v) || v.some((g) => typeof g !== "string")) return { ok: false, error: `Subsystem “${k.slice(0, 40)}” needs a list of patterns.` }; entries.push([k, v as string[]]); }
  } else {
    for (const line of text.split(/\r?\n/)) {
      const t = line.trim(); if (!t || t.startsWith("#")) continue;
      const i = t.indexOf(":"); if (i < 1) return { ok: false, error: `Line needs “name: pattern, pattern”: ${t.slice(0, 60)}` };
      entries.push([t.slice(0, i).trim(), t.slice(i + 1).split(",").map((g) => g.trim()).filter(Boolean)]);
    }
  }
  if (entries.length > 40) return { ok: false, error: "At most 40 subsystems." };
  const map: Record<string, string[]> = {};
  for (const [name, globs] of entries) {
    if (!SUBSYSTEM_NAME.test(name)) return { ok: false, error: `Subsystem name not allowed: ${name.slice(0, 60)}` };
    if (name in map) return { ok: false, error: `Subsystem listed twice: ${name}` };
    if (!globs.length) return { ok: false, error: `Subsystem “${name}” has no patterns.` };
    if (globs.length > 100) return { ok: false, error: `Subsystem “${name}” has more than 100 patterns.` };
    const g = parseGlobs(globs.join("\n")); if (!g.ok) return g;
    map[name] = g.globs;
  }
  return { ok: true, map };
}
export const formatSubsystemMap = (map: unknown): string => Object.entries((map && typeof map === "object" ? map : {}) as Record<string, unknown>).map(([k, v]) => `${k}: ${(Array.isArray(v) ? v : []).join(", ")}`).join("\n");

export async function configureRepository(db: PrismaClient, userId: string, repositoryId: string, p: { branch?: string; excludeGlobs?: string; subsystemMap?: string; disclosure?: "undecided" | "allowed" | "denied"; experienceId?: string | null; status?: "linked" | "paused" | "excluded" }): Promise<{ ok: true } | { ok: false; error: string }> {
  const data: Prisma.RepositoryUncheckedUpdateManyInput = {};
  if (p.branch !== undefined) { if (!BRANCH.test(p.branch) || p.branch.includes("..")) return { ok: false, error: "Invalid branch name." }; data.selectedBranch = p.branch; }
  if (p.excludeGlobs !== undefined) { const g = parseGlobs(p.excludeGlobs); if (!g.ok) return g; data.excludeGlobs = g.globs; }
  if (p.subsystemMap !== undefined) { const m = parseSubsystemMap(p.subsystemMap); if (!m.ok) return m; data.subsystemMap = json(m.map); }
  if (p.disclosure) data.disclosure = p.disclosure;
  if (p.status) data.status = p.status;
  if (p.experienceId !== undefined) {
    if (p.experienceId && !(await db.experience.findFirst({ where: { id: p.experienceId, userId }, select: { id: true } }))) return { ok: false, error: "That project or experience was not found." };
    data.experienceId = p.experienceId;
  }
  const n = await db.repository.updateMany({ where: { id: repositoryId, userId }, data });
  if (!n.count) return { ok: false, error: "Repository not found." };
  if (p.status === "excluded" || p.status === "paused") { await requestCancelActive(db, userId, repositoryId); if (p.status === "excluded") await invalidateAnalysisCache(db, userId, repositoryId, "repository excluded"); }
  await db.evidenceEvent.create({ data: { userId, entityType: "repository", entityId: repositoryId, action: "configured", actor: "owner", diff: json(Object.keys(p)) } });
  markEvidenceMutated(db, userId);
  return { ok: true };
}
async function requestCancelActive(db: PrismaClient, userId: string, repositoryId: string) {
  await db.repositorySyncJob.updateMany({ where: { userId, repositoryId, status: { in: ["queued", "running"] } }, data: { cancelRequested: true } });
}

/** Grants or revokes one provider. Granting is explicit and per provider; revoking takes effect for the next request of a running job. */
export async function setProviderConsent(db: PrismaClient, userId: string, repositoryId: string, provider: string, grant: boolean, now: Date = new Date()): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!PROVIDERS.includes(provider as ProviderChoice) || provider === LOCAL_ANALYSIS) return { ok: false, error: "Unknown provider." };
  if (!grant) { const r = await revokeProviderConsent(db, userId, repositoryId, provider, now); return r.ok ? { ok: true } : { ok: false, error: "Repository not found." }; }
  const repo = await db.repository.findFirst({ where: { id: repositoryId, userId, status: "linked" }, select: { aiAuthorization: true } });
  if (!repo) return { ok: false, error: "Repository not found or not linked." };
  await db.repository.updateMany({ where: { id: repositoryId, userId }, data: { aiAuthorization: json(grantAnalysis(repo.aiAuthorization, provider, now, "repository")) } });
  await db.evidenceEvent.create({ data: { userId, entityType: "repository", entityId: repositoryId, action: "ai_consent_granted", actor: "owner", diff: json({ provider }) } });
  return { ok: true };
}

/** Disconnect = stop everything, remove all AI grants, drop cached semantic results. Existing contributions are kept (history) and their eligibility follows the repository. */
export async function disconnectRepository(db: PrismaClient, userId: string, repositoryId: string, now: Date = new Date()): Promise<{ ok: boolean }> {
  const repo = await db.repository.findFirst({ where: { id: repositoryId, userId }, select: { aiAuthorization: true } });
  if (!repo) return { ok: false };
  await db.repository.updateMany({ where: { id: repositoryId, userId }, data: { status: "disconnected", aiAuthorization: {}, syncIntervalMinutes: null } });
  await requestCancelActive(db, userId, repositoryId);
  await invalidateAnalysisCache(db, userId, repositoryId, "repository disconnected", undefined, now);
  await db.evidenceEvent.create({ data: { userId, entityType: "repository", entityId: repositoryId, action: "disconnected", actor: "owner", diff: json({ revoked: Object.keys((repo.aiAuthorization ?? {}) as object) }) } });
  markEvidenceMutated(db, userId);
  return { ok: true };
}

export interface BudgetInput { maxCalls: number; maxInputTokens: number; maxOutputTokens: number; maxCostUsd: number }
export async function startIndexing(db: PrismaClient, userId: string, repositoryId: string) { return enqueueRepositorySync(db, { userId, repositoryId, trigger: "manual" }); }
/** Semantic analysis of the latest COMPLETE-or-partial snapshot of the selected branch. Needs a budget typed by the owner; there are no defaults. */
export async function startAnalysis(db: PrismaClient, userId: string, repositoryId: string, providers: string[], budget: BudgetInput, subsystems: string[] = []) {
  const snap = await db.repositorySnapshot.findFirst({ where: { repositoryId, userId }, orderBy: { analyzedAt: "desc" }, select: { commitSha: true } });
  if (!snap) return { ok: false as const, reason: "Index the repository first." };
  // Which subsystems are analysed is the owner's explicit choice and is checked against the stored grouping: analysis never silently covers the whole repository.
  const known = new Set((await db.repositorySubsystem.findMany({ where: { repositoryId, userId, state: { not: "removed" } }, select: { name: true } })).map((x) => x.name));
  const chosen = [...new Set(subsystems)];
  if (!chosen.length) return { ok: false as const, reason: "Choose at least one subsystem to analyse." };
  const unknown = chosen.filter((n) => !known.has(n));
  if (unknown.length) return { ok: false as const, reason: `Unknown subsystem: ${unknown[0].slice(0, 60)}. Re-index after changing the subsystem map.` };
  return enqueueRepositoryAnalysis(db, { userId, repositoryId, params: { commit: snap.commitSha, providers, budget, subsystems: chosen, maxSubsystems: chosen.length } });
}
/** Re-queues a failed or cancelled job as a NEW job (history is kept). Analysis retries need the same consent and budget checks again. */
export async function retryJob(db: PrismaClient, userId: string, jobId: string) {
  const j = await db.repositorySyncJob.findFirst({ where: { id: jobId, userId, status: { in: ["failed", "cancelled"] } } });
  if (!j) return { ok: false as const, reason: "Only a failed or cancelled job can be retried." };
  return j.kind === "analyze" ? enqueueRepositoryAnalysis(db, { userId, repositoryId: j.repositoryId, params: j.params }) : enqueueRepositorySync(db, { userId, repositoryId: j.repositoryId, trigger: "manual", branch: j.branch });
}
export const cancelJob = (db: PrismaClient, userId: string, jobId: string) => requestCancelSync(db, userId, jobId);

// ---- review calibration -------------------------------------------------------------------------------------------------------

/** Records the owner's quality judgement for later extraction calibration. Event only: no prompt, score or threshold changes. */
export async function classifyProposal(db: PrismaClient, userId: string, contributionId: string, label: string, note = ""): Promise<{ ok: boolean }> {
  if (!QUALITY_LABELS.includes(label as QualityLabel)) return { ok: false };
  const c = await db.contribution.findFirst({ where: { id: contributionId, userId }, select: { id: true, state: true, detail: true } });
  if (!c) return { ok: false };
  const x = (c.detail as { extraction?: { provider?: string; model?: string; promptVersion?: number; schemaVersion?: number } } | null)?.extraction ?? {};
  await db.evidenceEvent.create({ data: { userId, entityType: "contribution", entityId: c.id, action: "quality_label", toState: c.state, actor: "owner", diff: json({ label, note: note.slice(0, 300), extraction: x }) } });
  return { ok: true };
}
export interface CalibrationSummary { total: number; byLabel: Record<string, number>; note: string }
export async function calibrationSummary(db: PrismaClient, userId: string): Promise<CalibrationSummary> {
  const rows = await db.evidenceEvent.findMany({ where: { userId, action: "quality_label" }, select: { entityId: true, diff: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 2000 });
  const latest = new Map<string, string>(); for (const r of rows) if (!latest.has(r.entityId)) latest.set(r.entityId, String((r.diff as { label?: string } | null)?.label ?? ""));
  const byLabel: Record<string, number> = {}; for (const l of latest.values()) byLabel[l] = (byLabel[l] ?? 0) + 1;
  return { total: latest.size, byLabel, note: latest.size < 30 ? "Too few reviews to draw conclusions; nothing is adjusted automatically." : "Recorded for manual calibration only; nothing is adjusted automatically." };
}

// ---- read models --------------------------------------------------------------------------------------------------------------

export interface JobView { id: string; kind: string; status: string; trigger: string; attempts: number; note: string | null; phase: string | null; done: number | null; total: number | null; createdAt: Date; finishedAt: Date | null; usage: Record<string, unknown> }
export interface RepositoryView {
  id: string; fullName: string; visibility: string; status: string; health: string; healthDetail: string | null; connection: string; branch: string | null; defaultBranch: string | null;
  experienceId: string | null; experienceTitle: string | null; disclosure: string; grants: string[]; excludeGlobs: string[]; subsystemMapText: string; subsystems: { name: string; files: number; basis: string; confidence: string; state: string }[]; syncIntervalMinutes: number | null; lastSyncedSha: string | null; lastSyncedAt: Date | null;
  snapshot: { commitSha: string; status: string; files: number; limitations: string[]; analyzedAt: Date } | null; indexing: JobView | null; analysis: JobView | null; history: JobView[];
}
const toJob = (j: { id: string; kind: string; status: string; trigger: string; attempts: number; error: string | null; progress: unknown; createdAt: Date; finishedAt: Date | null; usage: unknown }): JobView => {
  const p = (j.progress ?? {}) as { phase?: string; done?: number; total?: number };
  return { id: j.id, kind: j.kind, status: j.status, trigger: j.trigger, attempts: j.attempts, note: j.error, phase: p.phase ?? null, done: p.done ?? null, total: p.total ?? null, createdAt: j.createdAt, finishedAt: j.finishedAt, usage: (j.usage ?? {}) as Record<string, unknown> };
};
export async function loadRepositories(db: PrismaClient, userId: string): Promise<RepositoryView[]> {
  const rows = await db.repository.findMany({
    where: { userId }, orderBy: { updatedAt: "desc" }, take: 100,
    include: { experience: { select: { title: true } }, subsystems: { where: { state: { not: "removed" } }, select: { name: true, state: true, deterministic: true }, orderBy: { name: "asc" }, take: 60 }, syncJobs: { orderBy: { createdAt: "desc" }, take: 12 }, snapshots: { orderBy: { analyzedAt: "desc" }, take: 1, select: { commitSha: true, status: true, limitations: true, stats: true, analyzedAt: true } } },
  });
  return rows.map((r) => {
    const jobs = r.syncJobs.map(toJob); const s = r.snapshots[0];
    return {
      id: r.id, fullName: `${r.owner}/${r.name}`, visibility: r.visibility, status: r.status, health: r.health, healthDetail: r.healthDetail, connection: r.connection, branch: r.selectedBranch, defaultBranch: r.defaultBranch,
      experienceId: r.experienceId, experienceTitle: r.experience?.title ?? null, disclosure: r.disclosure, grants: Object.keys((r.aiAuthorization ?? {}) as object), excludeGlobs: r.excludeGlobs, subsystemMapText: formatSubsystemMap(r.subsystemMap), subsystems: r.subsystems.map((x) => { const d = (x.deterministic ?? {}) as { files?: number; basis?: string; confidence?: string }; return { name: x.name, files: Number(d.files ?? 0), basis: String(d.basis ?? "?"), confidence: String(d.confidence ?? "?"), state: x.state }; }), syncIntervalMinutes: r.syncIntervalMinutes,
      lastSyncedSha: r.lastSyncedSha, lastSyncedAt: r.lastSyncedAt,
      snapshot: s ? { commitSha: s.commitSha, status: s.status, files: Number((s.stats as { files?: number } | null)?.files ?? 0), limitations: Array.isArray(s.limitations) ? (s.limitations as string[]).slice(0, 4) : [], analyzedAt: s.analyzedAt } : null,
      // Indexing and semantic analysis are reported independently.
      indexing: jobs.find((j) => j.kind !== "analyze") ?? null, analysis: jobs.find((j) => j.kind === "analyze") ?? null, history: jobs.slice(0, 8),
    };
  });
}

export interface ContributionView {
  id: string; title: string; experienceId: string; experienceTitle: string; subsystem: string | null; repository: string | null; state: string; ownership: string; involvement: string; implementationStatus: string; disclosure: string; sourceStatus: string;
  historical: ReturnType<typeof historicalClass>; eligible: boolean; reason: string | null; origin: string; confidence: number | null;
  detail: { problem?: string; action?: string; mechanism?: string; outcome?: string; validation?: string; validationExecuted?: string; limitations: string[]; technologies: { name: string; role: string; evidence: string }[]; inferences: string[]; ownerContext: { at: string; text: string }[]; suggestion: unknown; conflictsWith?: string };
  claims: { id: string; type: string; statement: string; verification: string; verifiedBy: string | null; metrics: { name: string; originalText: string; qualifier: string; provenance: string }[]; sources: { path: string | null; lines: string | null; commit: string | null; kind: string; role: string }[] }[];
  skills: string[]; competencies: string[]; quality: string | null; version: number;
}
export async function loadContributions(db: PrismaClient, userId: string, opts: { repositoryId?: string; origin?: string } = {}): Promise<ContributionView[]> {
  const { documentEligibility } = await import("../profile/attribution");
  const rows = await db.contribution.findMany({
    where: { userId, ...(opts.repositoryId ? { repositoryId: opts.repositoryId } : {}), ...(opts.origin ? { origin: opts.origin } : {}), state: { not: "superseded" } }, orderBy: [{ updatedAt: "desc" }], take: 300,
    include: {
      experience: { select: { title: true } }, subsystem: { select: { name: true } }, repository: { select: { owner: true, name: true, disclosure: true } },
      skills: { include: { skill: { select: { name: true } } } }, competencies: { include: { competency: { select: { name: true } } } },
      claims: { include: { metrics: true, sources: { include: { source: true } } } },
    },
  });
  const events = rows.length ? await db.evidenceEvent.findMany({ where: { userId, entityType: "contribution", entityId: { in: rows.map((r) => r.id) } }, orderBy: { createdAt: "desc" }, take: 3000, select: { entityId: true, action: true, diff: true } }) : [];
  const last = new Map<string, string>(); const quality = new Map<string, string>();
  for (const e of events) { if (!last.has(e.entityId) && e.action !== "quality_label") last.set(e.entityId, e.action); if (e.action === "quality_label" && !quality.has(e.entityId)) quality.set(e.entityId, String((e.diff as { label?: string } | null)?.label ?? "")); }
  return rows.map((c) => {
    const d = (c.detail && typeof c.detail === "object" && !Array.isArray(c.detail) ? c.detail : {}) as Record<string, unknown>;
    const snap = { state: c.state, sourceStatus: c.sourceStatus, detail: d } as Pick<ContributionSnapshot, "state" | "sourceStatus" | "detail">;
    const el = documentEligibility({ state: c.state as never, ownership: c.ownership as never, disclosure: c.disclosure as never, implementationStatus: c.implementationStatus as never, origin: c.origin as never, repositoryDisclosure: (c.repository?.disclosure ?? null) as never, sourceRemovedUnconfirmed: c.sourceStatus === "removed" && !d.historicalConfirmedAt });
    const str = (k: string) => (typeof d[k] === "string" ? (d[k] as string) : undefined);
    return {
      id: c.id, title: c.title, experienceId: c.experienceId, experienceTitle: c.experience.title, subsystem: c.subsystem?.name ?? null, repository: c.repository ? `${c.repository.owner}/${c.repository.name}` : null, state: c.state, ownership: c.ownership, involvement: c.involvement,
      implementationStatus: c.implementationStatus, disclosure: c.disclosure, sourceStatus: c.sourceStatus, historical: historicalClass(snap, last.get(c.id)), eligible: c.legacyAccomplishmentId ? true : el.eligible, reason: c.legacyAccomplishmentId ? null : el.reason, origin: c.origin,
      confidence: c.claims.find((x) => x.claimType === "action")?.extractionConfidence ?? null,
      detail: { problem: str("problem"), action: str("action"), mechanism: str("mechanism"), outcome: str("outcome"), validation: str("validation"), validationExecuted: str("validationExecuted"), limitations: Array.isArray(d.limitations) ? (d.limitations as string[]) : [], technologies: Array.isArray(d.technologies) ? (d.technologies as { name: string; role: string; evidence: string }[]) : [], inferences: Array.isArray(d.inferences) ? (d.inferences as string[]) : [], ownerContext: Array.isArray(d.ownerContext) ? (d.ownerContext as { at: string; text: string }[]) : [], suggestion: d.attributionSuggestion ?? null, conflictsWith: str("conflictsWith") },
      claims: c.claims.map((x) => ({ id: x.id, type: x.claimType, statement: x.statement, verification: x.verification, verifiedBy: x.verifiedBy, metrics: x.metrics.map((m) => ({ name: m.name, originalText: m.originalText, qualifier: m.qualifier, provenance: (m.methodology ?? "").startsWith("recorded") ? "recorded" : "documented" })), sources: x.sources.map((s) => ({ path: s.source.path, lines: s.source.lineStart ? `${s.source.lineStart}${s.source.lineEnd && s.source.lineEnd !== s.source.lineStart ? `-${s.source.lineEnd}` : ""}` : null, commit: s.source.commitSha?.slice(0, 10) ?? null, kind: s.source.kind, role: s.role })) })),
      skills: c.skills.map((s) => s.skill.name), competencies: c.competencies.map((k) => k.competency.name), quality: quality.get(c.id) ?? null, version: c.version,
    };
  });
}
export { safeRepoPath };
