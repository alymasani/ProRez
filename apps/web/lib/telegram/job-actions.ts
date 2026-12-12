/**
 * Actionable job alerts: inline keyboard + callback handling.
 *
 * Buttons: View job (ProRez page when PROREZ_PUBLIC_URL is set, else the
 * original posting), Apply (the original posting, only when it differs from
 * View), and three callbacks — Save, Dismiss, Why this matches.
 *
 * Callback data is `<action>:<outbox id>` (≤ 64 bytes). The outbox id is an
 * opaque UUID of an alert ProRez already sent to that user: it carries no job
 * or personal data, and resolving it re-checks ownership. Nothing in a callback
 * can name an arbitrary job or user. Applications are never submitted.
 */
import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { planDiscoveryAction } from "../jobs/discovery";
import { changeDiscoveryStatus } from "../jobs/service";
import { saveRecommendationFeedback } from "../recommend/service";
import type { InlineKeyboard, TelegramUpdate } from "./api";
import { appLink } from "./commands";
import { quickApplyEnabled } from "../quick-apply/config";
import { planCallback } from "../quick-apply/callbacks";

export const JOB_ACTIONS = { s: "save", d: "dismiss", w: "why" } as const;
export type JobAction = (typeof JOB_ACTIONS)[keyof typeof JOB_ACTIONS];
const CALLBACK = /^([sdw]):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export function parseJobCallback(data: string | undefined): { action: JobAction; outboxId: string } | null {
  const m = CALLBACK.exec(data ?? "");
  return m ? { action: JOB_ACTIONS[m[1] as keyof typeof JOB_ACTIONS], outboxId: m[2] } : null;
}

function safeExternal(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * Inline keyboard for one job alert. With M19 enabled a first row offers Quick Apply (prepare a tailored package in
 * ProRez; nothing is submitted), distinct from "Apply ↗" (the employer's own page).
 */
export function jobKeyboard(outboxId: string, job: { id: string; postingUrl: string | null }, base = process.env.PROREZ_PUBLIC_URL, quickApply = quickApplyEnabled()): InlineKeyboard {
  const original = safeExternal(job.postingUrl);
  const view = appLink(`/jobs/${encodeURIComponent(job.id)}`, base) || original;
  const links = [
    ...(view ? [{ text: "View job", url: view }] : []),
    ...(original && original !== view ? [{ text: quickApply ? "Apply ↗ (employer site)" : "Apply", url: original }] : []),
  ];
  return {
    inline_keyboard: [
      ...(quickApply ? [[{ text: "⚡ Quick Apply (prepare package)", callback_data: planCallback(outboxId) }]] : []),
      ...(links.length ? [links] : []),
      [
        { text: "Save", callback_data: `s:${outboxId}` },
        { text: "Dismiss", callback_data: `d:${outboxId}` },
        { text: "Why this matches", callback_data: `w:${outboxId}` },
      ],
    ],
  };
}

export type CallbackResolution =
  | { ok: true; callbackId: string; chatId: bigint; userId: string; jobId: string; action: JobAction }
  | { ok: false; callbackId: string; answer: string };

/**
 * Authorizes a button press inside the update transaction: private chat, the
 * linked Telegram user, an owner account, and an alert sent to that account
 * about a job that still exists.
 */
export async function resolveJobCallback(tx: Prisma.TransactionClient, cb: NonNullable<TelegramUpdate["callback_query"]>): Promise<CallbackResolution> {
  const deny = (answer: string) => ({ ok: false as const, callbackId: cb.id, answer });
  const parsed = parseJobCallback(cb.data);
  if (!parsed) return deny("This button is not recognised.");
  const chat = cb.message?.chat;
  if (cb.from.is_bot || !chat || chat.type !== "private" || chat.id !== cb.from.id) return deny("Use this button in your private ProRez chat.");
  const chatId = BigInt(chat.id);
  const linked = await tx.telegramConnection.findUnique({ where: { chatId }, include: { user: { select: { role: true } } } });
  if (!linked || linked.telegramUserId !== BigInt(cb.from.id) || linked.user.role !== "owner") return deny("This chat is not connected to ProRez.");
  const alert = await tx.notificationOutbox.findUnique({ where: { id: parsed.outboxId }, select: { userId: true, jobId: true } });
  if (!alert || alert.userId !== linked.userId) return deny("This alert is no longer available.");
  if (!alert.jobId || !(await tx.jobPosting.findUnique({ where: { id: alert.jobId }, select: { id: true } }))) return deny("This job is no longer in ProRez.");
  return { ok: true, callbackId: cb.id, chatId, userId: linked.userId, jobId: alert.jobId, action: parsed.action };
}

/** Evidence-grounded explanation from the stored recommendation (no model calls). */
export async function explainMatch(db: PrismaClient | Prisma.TransactionClient, userId: string, jobId: string): Promise<string> {
  const [job, rec] = await Promise.all([
    db.jobPosting.findUnique({ where: { id: jobId }, select: { title: true, company: true } }),
    db.jobRecommendation.findUnique({ where: { userId_jobId: { userId, jobId } } }),
  ]);
  if (!job) return "This job is no longer in ProRez.";
  if (!rec) return `${job.title} · ${job.company}\nNo skill analysis is stored for this job yet. Open it in ProRez to refresh recommendations.`;
  type Skill = { name?: string; skillId?: string; status?: string; fromSkill?: string | null; priority?: string };
  const skills = ((rec.requirements as { skills?: Skill[] } | null)?.skills ?? []).filter((s) => s.status);
  const name = (s: Skill) => s.name ?? s.skillId ?? "skill";
  const direct = skills.filter((s) => s.status === "direct").map(name);
  const transfer = skills.filter((s) => s.status?.endsWith("_transfer")).map((s) => `${name(s)} (from ${s.fromSkill ?? "a related skill"})`);
  const missing = skills.filter((s) => (s.status === "missing" || s.status === "gap") && s.priority === "required").map(name);
  const gates = Array.isArray(rec.gates) ? (rec.gates as unknown[]).filter((g): g is string => typeof g === "string") : [];
  const list = (label: string, items: string[]) => (items.length ? `${label}: ${items.slice(0, 8).join(", ")}${items.length > 8 ? ` (+${items.length - 8} more)` : ""}` : null);
  return [
    `Why this matches: ${job.title} · ${job.company}`,
    `Relevance ${Math.round(rec.score)} (${rec.category})`,
    list("Direct skills (confirmed evidence)", direct),
    list("Transferable skills", transfer),
    list("Required skills not yet evidenced", missing),
    ...gates.slice(0, 3).map((g) => `Check: ${g}`),
    direct.length + transfer.length === 0 ? "No specific skills were matched; the score comes from location and role fit." : null,
  ].filter(Boolean).join("\n");
}

/**
 * Runs an authorized action through the same services as the web app.
 * Idempotent: saving a saved job or dismissing twice changes nothing.
 */
export async function runJobAction(db: PrismaClient, r: Extract<CallbackResolution, { ok: true }>): Promise<{ answer: string; reply?: string }> {
  if (r.action === "why") return { answer: "Sent the match details.", reply: await explainMatch(db, r.userId, r.jobId) };
  if (r.action === "dismiss") {
    const result = await saveRecommendationFeedback(db, r.userId, r.jobId, "dismissed");
    return { answer: result.ok ? "Dismissed. It won't appear in your matches." : "There is no recommendation to dismiss for this job." };
  }
  const job = await db.jobPosting.findUnique({ where: { id: r.jobId }, select: { discoveryStatus: true } });
  if (!job) return { answer: "This job is no longer in ProRez." };
  if (job.discoveryStatus === "saved") return { answer: "Already in your saved jobs." };
  const plan = planDiscoveryAction(job.discoveryStatus, "save", null);
  if (!plan.ok) return { answer: plan.message.slice(0, 180) };
  const result = await changeDiscoveryStatus(db, r.jobId, "save", job.discoveryStatus);
  if (result.ok) return { answer: "Saved to your ProRez jobs." };
  // A concurrent tap may have saved it first.
  const now = await db.jobPosting.findUnique({ where: { id: r.jobId }, select: { discoveryStatus: true } });
  return { answer: now?.discoveryStatus === "saved" ? "Already in your saved jobs." : result.message.slice(0, 180) };
}
