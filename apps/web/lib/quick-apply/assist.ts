/**
 * M20E resumable applications: where an approved package stands on the employer's site, kept in the package's
 * existing `handoff` JSON (no migration). ProRez only RECORDS what the extension recognised on the owner's own
 * browser page (sign-in needed, form ready, ...) and resumes with the same approved documents: it never signs in,
 * never stores passwords, cookies or codes, never regenerates documents and never marks anything submitted.
 */
import type { PrismaClient } from "../generated/prisma/client";
import type { AccessState } from "../autofill/access";
import { enqueueNotification } from "../telegram/outbox";
import { notifyWorkerLane } from "../worker/pg-wakeup";
import { quickApplyPrefs, telegramPanelV2 } from "./config";
import { ownedPackage, type Package } from "./service";

export const ASSIST_STATES = [
  "documents_ready", "authentication_required", "registration_required", "verification_required", "human_intervention_required",
  "form_ready", "autofill_in_progress", "review_required", "paused",
] as const;
export type AssistState = typeof ASSIST_STATES[number];
/** States only the owner can resolve on the employer's site. */
export const NEEDS_YOU: ReadonlySet<AssistState> = new Set(["authentication_required", "registration_required", "verification_required", "human_intervention_required"]);

export interface AssistEntry { state: AssistState; at: string; event?: "resumed" | "paused"; provider?: string | null; path?: string | null; reason?: string | null }
export interface Assist { state: AssistState; since: string; history: AssistEntry[] }

const LABEL: Record<AssistState, string> = {
  documents_ready: "documents ready; open the employer's application",
  authentication_required: "sign-in needed on the employer's site (do it in your browser)",
  registration_required: "the employer asks you to create an account (do it in your browser)",
  verification_required: "the employer sent a verification code or email (enter it in your browser)",
  human_intervention_required: "a CAPTCHA or check on the employer's site needs you",
  form_ready: "application form open and ready to fill",
  autofill_in_progress: "filling in progress",
  review_required: "filled; review the remaining fields, then submit yourself",
  paused: "paused; return to the application page to resume",
};
export const assistLabel = (s: AssistState) => LABEL[s];

export function readAssist(pkg: Pick<Package, "handoff">): Assist | null {
  const a = (pkg.handoff as { assist?: unknown } | null)?.assist as Assist | undefined;
  return a && typeof a === "object" && (ASSIST_STATES as readonly string[]).includes(a.state) ? a : null;
}

/** Host plus path with ids masked; never the query string or fragment (they can carry tokens). */
export function pathPattern(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const path = u.pathname.split("/").map((seg) => (/\d/.test(seg) && seg.length > 3 ? ":id" : seg.slice(0, 40))).join("/").slice(0, 120);
    return `${u.hostname}${path}`;
  } catch { return null; }
}

/** Maps a page classification to a package state; "no_form" changes nothing. */
export function stateFromAccess(a: AccessState): AssistState | null {
  return a === "no_form" ? null : a;
}

export type AssistResult = { ok: true; changed: boolean; assist: Assist } | { ok: false; code: string; message: string };

/**
 * Records a state change for the owner's approved package. Idempotent (same state = no change). Only approved
 * packages move; submission is recorded only by the existing explicit owner confirmation, never here.
 */
export async function recordAssistState(db: PrismaClient, userId: string, packageId: string, input: { state: AssistState; event?: "resumed" | "paused"; provider?: string | null; url?: string | null; reason?: string | null }, now = new Date()): Promise<AssistResult> {
  if (!(ASSIST_STATES as readonly string[]).includes(input.state)) return { ok: false, code: "validation", message: "Unknown state." };
  const pkg = await ownedPackage(db, userId, packageId);
  if (!pkg) return { ok: false, code: "not_found", message: "No such application package." };
  if (pkg.status !== "approved") return { ok: false, code: "invalid_transition", message: pkg.status === "submitted" ? "This application is already recorded as submitted." : "Only an approved package can be resumed on the employer's site." };
  const prev = readAssist(pkg);
  if (prev && prev.state === input.state && !input.event) return { ok: true, changed: false, assist: prev };
  const entry: AssistEntry = { state: input.state, at: now.toISOString(), ...(input.event ? { event: input.event } : {}), provider: input.provider?.slice(0, 40) ?? null, path: pathPattern(input.url), reason: input.reason?.slice(0, 160) ?? null };
  const assist: Assist = { state: input.state, since: prev && prev.state === input.state ? prev.since : entry.at, history: [...(prev?.history ?? []), entry].slice(-20) };
  // Atomic on the one key, so concurrent writers of other handoff keys are not overwritten.
  const n = await db.$executeRaw`UPDATE application_packages SET handoff = jsonb_set(COALESCE(handoff, '{}'::jsonb), '{assist}', ${JSON.stringify(assist)}::jsonb), updated_at = ${now}
    WHERE id = ${pkg.id}::uuid AND user_id = ${userId}::uuid AND status = 'approved' AND revision = ${pkg.revision}`;
  if (n !== 1) return { ok: false, code: "version_conflict", message: "The package changed; reopen it." };
  await db.applicationEvent.create({ data: { applicationId: pkg.applicationId, type: "preparation_status_changed", source: "manual", message: `Employer site: ${LABEL[input.state]}${input.event === "resumed" ? " (resumed with the same approved documents)" : ""}. Not a submission.`, metadata: { packageId: pkg.id, assist: entry as object, observed: true }, occurredAt: now } }).catch(() => undefined);
  await afterChange(db, pkg, prev?.state ?? null, input.state, now);
  return { ok: true, changed: true, assist };
}

/** Telegram: the panel shows the state (v2 redraws it); a notifying line only for "needs you" and only if enabled. */
async function afterChange(db: PrismaClient, pkg: Package, prev: AssistState | null, next: AssistState, now: Date) {
  if (!pkg.telegramChatId) return;
  if (telegramPanelV2() && pkg.progressMessageId) {
    await db.applicationPackage.updateMany({ where: { id: pkg.id }, data: { progressHash: null } });
    notifyWorkerLane(db, "packages");
  }
  if (!NEEDS_YOU.has(next) || prev === next) return;
  const master = await db.masterResume.findUnique({ where: { userId: pkg.userId }, select: { letterPreferences: true } });
  if (!quickApplyPrefs(master?.letterPreferences).notifyBlockers) return;
  const job = await db.jobPosting.findUnique({ where: { id: pkg.jobId }, select: { title: true, company: true } });
  await enqueueNotification(db, {
    userId: pkg.userId, type: "package_ready", jobId: pkg.jobId, dedupeKey: `package-blocker:${pkg.id}:${next}:${pkg.revision}:${now.toISOString().slice(0, 10)}`, extra: { packageId: pkg.id },
    text: `Needs you on the employer's site: ${job?.title ?? "application"} · ${job?.company ?? ""}. ${LABEL[next][0].toUpperCase()}${LABEL[next].slice(1)}. ProRez never asks for passwords or codes; it resumes with the same approved documents.`,
  });
}

export type QueueGroup = "ready_to_fill" | "needs_you" | "review_before_submitting" | "submitted";
export interface QueueItem { packageId: string; jobId: string; title: string; company: string; state: AssistState | "manually_submitted"; since: string | null; group: QueueGroup; postingUrl: string | null }

/** Dashboard queue: reads application packages (not a separate tracker). */
export async function assistQueue(db: PrismaClient, userId: string): Promise<Record<QueueGroup, QueueItem[]>> {
  const pkgs = await db.applicationPackage.findMany({
    where: { userId, status: { in: ["approved", "submitted"] } },
    select: { id: true, jobId: true, status: true, handoff: true },
    orderBy: { updatedAt: "desc" },
    take: 200,
  });
  const out: Record<QueueGroup, QueueItem[]> = { ready_to_fill: [], needs_you: [], review_before_submitting: [], submitted: [] };
  if (!pkgs.length) return out;
  const jobs = new Map((await db.jobPosting.findMany({ where: { id: { in: pkgs.map((p) => p.jobId) } }, select: { id: true, title: true, company: true, postingUrl: true } })).map((j) => [j.id, j]));
  for (const p of pkgs) {
    const a = readAssist(p);
    const state: QueueItem["state"] = p.status === "submitted" ? "manually_submitted" : a?.state ?? "documents_ready";
    const group: QueueGroup = state === "manually_submitted" ? "submitted" : NEEDS_YOU.has(state as AssistState) ? "needs_you" : state === "review_required" || state === "autofill_in_progress" ? "review_before_submitting" : "ready_to_fill";
    const j = jobs.get(p.jobId);
    out[group].push({ packageId: p.id, jobId: p.jobId, title: j?.title ?? "", company: j?.company ?? "", state, since: a?.since ?? null, group, postingUrl: j?.postingUrl ?? null });
  }
  return out;
}

export type DashboardQueueGroup =
  | "needs_you"
  | "paused"
  | "awaiting_approval"
  | "ready_to_fill"
  | "review_before_submitting"
  | "submitted";

export interface DashboardQueueItem {
  packageId: string;
  jobId: string;
  title: string;
  company: string;
  packageStatus: string;
  state: AssistState | "awaiting_approval" | "preparing" | "manually_submitted";
  stateLabel: string;
  reason: string | null;
  since: string | null;
  updatedAt: string;
  group: DashboardQueueGroup;
  postingUrl: string | null;
}

export type DashboardApplicationQueue = Record<DashboardQueueGroup, DashboardQueueItem[]>;

/**
 * Full dashboard application queue (M20E): narrow projection over `application_packages` + `job_postings`
 * separating blocked (needs_you), paused, awaiting approval, ready to fill, review before submitting, and submitted.
 */
export async function dashboardApplicationQueue(db: PrismaClient, userId: string): Promise<DashboardApplicationQueue> {
  const out: DashboardApplicationQueue = {
    needs_you: [],
    paused: [],
    awaiting_approval: [],
    ready_to_fill: [],
    review_before_submitting: [],
    submitted: [],
  };
  const pkgs = await db.applicationPackage.findMany({
    where: { userId, status: { in: ["preparing", "review_ready", "approved", "submitted"] } },
    select: { id: true, jobId: true, status: true, handoff: true, updatedAt: true },
    orderBy: { updatedAt: "desc" },
    take: 200,
  });
  if (!pkgs.length) return out;
  const jobs = new Map(
    (
      await db.jobPosting.findMany({
        where: { id: { in: [...new Set(pkgs.map((p) => p.jobId))] } },
        select: { id: true, title: true, company: true, postingUrl: true },
      })
    ).map((j) => [j.id, j]),
  );
  for (const p of pkgs) {
    const j = jobs.get(p.jobId);
    const a = readAssist(p);
    const lastEntry = a?.history[a.history.length - 1] ?? null;
    let state: DashboardQueueItem["state"];
    let stateLabel: string;
    let group: DashboardQueueGroup;
    if (p.status === "submitted") {
      state = "manually_submitted";
      stateLabel = "Submitted (confirmed by you)";
      group = "submitted";
    } else if (p.status === "preparing") {
      state = "preparing";
      stateLabel = "Preparing tailored documents";
      group = "awaiting_approval";
    } else if (p.status === "review_ready") {
      state = "awaiting_approval";
      stateLabel = "Documents ready — awaiting your approval";
      group = "awaiting_approval";
    } else {
      const s: AssistState = a?.state ?? "documents_ready";
      state = s;
      stateLabel = LABEL[s];
      if (NEEDS_YOU.has(s)) group = "needs_you";
      else if (s === "paused") group = "paused";
      else if (s === "review_required" || s === "autofill_in_progress") group = "review_before_submitting";
      else group = "ready_to_fill";
    }
    out[group].push({
      packageId: p.id,
      jobId: p.jobId,
      title: j?.title ?? "Untitled role",
      company: j?.company ?? "Unknown employer",
      packageStatus: p.status,
      state,
      stateLabel,
      reason: lastEntry?.reason ?? null,
      since: a?.since ?? null,
      updatedAt: p.updatedAt.toISOString(),
      group,
      postingUrl: j?.postingUrl ?? null,
    });
  }
  return out;
}
