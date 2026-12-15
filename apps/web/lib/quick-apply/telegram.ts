/**
 * M19 Telegram Quick Apply: callback authorization, owner actions and the package coordinator pass.
 *
 * - Callbacks are authorized inside the Telegram update transaction (private chat, the linked Telegram user, an owner
 *   account; plan/start buttons must belong to an alert sent to that owner; package buttons must be signed and name
 *   a package of that owner). Execution happens after commit, like the existing Save/Dismiss actions, so polling is
 *   never blocked by generation: a tap only queues Studio tasks.
 * - No model is called for any button, progress update, status read or check.
 * - Every reply goes through the durable outbox (retries, 429 pauses). Progress is one message edited in place.
 */
import type { Prisma, PrismaClient } from "../generated/prisma/client";
import { appLink } from "../telegram/commands";
import { enqueueNotification } from "../telegram/outbox";
import { afterQuietHours } from "../telegram/time";
import { isMessageGone, type InlineKeyboard, type TelegramApi, type TelegramUpdate } from "../telegram/api";
import { intelConfigFromEnv, modelFor } from "../intelligence/config";
import { callbackSecret, packageCallback, parseQuickApplyCallback, REVISION_BOUND, type QuickApplyCallback } from "./callbacks";
import { defaultLetterMode, quickApplyEnabled, quickApplyPrefs, telegramPanelV2 } from "./config";
import { confirmKeyboard, handoffText, packageKeyboard, planKeyboard, planText, progressText, readyText } from "./messages";
import { quickApplyPreflight } from "./preflight";
import {
  activePackageForJob, advancePackage, approvePackage, cancelPackage, claimPackages, packageView, recordEmployerOpened, recordPackageSubmitted,
  releasePackage, requestPackage, retryPackage, setHandoffDevice, type AdvanceResult, type Package,
} from "./service";
import { createHash } from "node:crypto";
import { storeFromEnv } from "../documents/store";
import { m21AuthorizedApplyEnabled } from "./m21/config";
import { authorizeApplicationSnapshot, invalidateM21Authorization, readM21State } from "./m21/snapshot";
import { ensurePackageBoundPdfs } from "./pdf-prep";

type Tx = Prisma.TransactionClient;
export type QuickApplyResolution =
  | { ok: true; callbackId: string; chatId: bigint; userId: string; cb: QuickApplyCallback; jobId: string | null;
      /** The message the tapped button sits on (panel v2 edits it in place). */
      messageId?: bigint | null }
  | { ok: false; callbackId: string; answer: string };

export async function resolveQuickApplyCallback(tx: Tx, cb: NonNullable<TelegramUpdate["callback_query"]>, env = process.env): Promise<QuickApplyResolution> {
  const deny = (answer: string) => ({ ok: false as const, callbackId: cb.id, answer });
  const parsed = parseQuickApplyCallback(cb.data, callbackSecret(env));
  if (!parsed) return deny("This button is not recognised or has expired.");
  const chat = cb.message?.chat;
  if (cb.from.is_bot || !chat || chat.type !== "private" || chat.id !== cb.from.id) return deny("Use this button in your private ProRez chat.");
  const chatId = BigInt(chat.id);
  const linked = await tx.telegramConnection.findUnique({ where: { chatId }, include: { user: { select: { role: true } } } });
  if (!linked || linked.telegramUserId !== BigInt(cb.from.id) || linked.user.role !== "owner") return deny("This chat is not connected to ProRez.");
  if (!quickApplyEnabled(env)) return deny("Quick Apply is not enabled on this ProRez instance.");
  if (parsed.kind === "package") {
    const pkg = await tx.applicationPackage.findUnique({ where: { id: parsed.packageId }, select: { userId: true } });
    if (!pkg || pkg.userId !== linked.userId) return deny("This application package is no longer available.");
    return { ok: true, callbackId: cb.id, chatId, userId: linked.userId, cb: parsed, jobId: null, messageId: cb.message ? BigInt(cb.message.message_id) : null };
  }
  const alert = await tx.notificationOutbox.findUnique({ where: { id: parsed.outboxId }, select: { userId: true, jobId: true } });
  if (!alert || alert.userId !== linked.userId || !alert.jobId) return deny("This alert is no longer available.");
  return { ok: true, callbackId: cb.id, chatId, userId: linked.userId, cb: parsed, jobId: alert.jobId, messageId: cb.message ? BigInt(cb.message.message_id) : null };
}

interface Reply { text: string; keyboard?: InlineKeyboard }
export interface ActionOutcome {
  answer: string; reply?: Reply; progressFor?: Package;
  /** Panel v2: the package whose panel to redraw when there is no reply (cancel, retry, submission recorded). */
  refresh?: string;
  /** Panel v2: the reply replaces the panel temporarily; add a way back to it. */
  back?: { id: string; revision: number };
  /** Panel v2: the package a regeneration replaced (its panel moves to the new package). */
  replaces?: string;
}

const studioLink = (jobId: string) => appLink(`/jobs/${encodeURIComponent(jobId)}/apply`) || null;

async function ownerToday(db: PrismaClient, userId: string, now: Date) {
  const tz = (await db.notificationPreferences.findUnique({ where: { userId }, select: { timeZone: true } }))?.timeZone ?? "America/Edmonton";
  try { return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now); }
  catch { return now.toISOString().slice(0, 10); }
}

function statusReplyFromView(view: Awaited<ReturnType<typeof packageView>>, secret: Buffer): Reply {
  const pkg = view.package;
  const text = ["review_ready", "approved"].includes(pkg.status) ? readyText(view) : progressText(view);
  return { text, keyboard: packageKeyboard(view, secret, studioLink(pkg.jobId)) };
}

async function statusReply(db: PrismaClient, pkg: Package, secret: Buffer): Promise<Reply> {
  return statusReplyFromView(await packageView(db, pkg), secret);
}

/** Executes an authorized Quick Apply tap. Idempotent: repeating it returns the existing package or state. */
export async function runQuickApplyAction(db: PrismaClient, r: Extract<QuickApplyResolution, { ok: true }>, now = new Date()): Promise<ActionOutcome> {
  const secret = callbackSecret();
  if (!secret) return { answer: "Quick Apply buttons are not configured (missing signing secret)." };
  const cb = r.cb;
  if (cb.kind === "plan") {
    const live = await activePackageForJob(db, r.userId, r.jobId!);
    if (live) return { answer: "This job already has a package.", reply: await statusReply(db, (await advancePackage(db, live.id, now))?.package ?? live, secret) };
    const pre = await quickApplyPreflight(db, r.userId, r.jobId!, now);
    if (!pre.ok) return { answer: pre.reason.slice(0, 180), reply: { text: `Quick Apply can't start: ${pre.reason}` } };
    const job = await db.jobPosting.findUniqueOrThrow({ where: { id: r.jobId! }, select: { title: true, company: true } });
    const mode = defaultLetterMode(pre.prefs, pre.letterRequested);
    const model = modelFor(intelConfigFromEnv().defaultMode, intelConfigFromEnv(), "generate").label;
    return { answer: "Here's what Quick Apply will do.", reply: { text: planText({ title: job.title, company: job.company, defaultMode: mode, letterRequested: pre.letterRequested, concerns: pre.concerns, draftVersion: pre.existingDraft?.version ?? null, model }), keyboard: planKeyboard((cb as { outboxId: string }).outboxId, mode, !!pre.existingDraft) } };
  }
  if (cb.kind === "start") {
    const out = await requestPackage(db, r.userId, { jobId: r.jobId!, letterMode: cb.letter ? "with_letter" : "resume_only", reuseDraft: cb.reuse, source: "telegram", chatId: r.chatId }, now);
    if (out.kind === "blocked") return { answer: out.reason.slice(0, 180), reply: { text: `Quick Apply can't start: ${out.reason}` } };
    if (out.kind === "existing") return { answer: "Already prepared or in progress — showing it.", reply: await statusReply(db, out.package, secret) };
    return { answer: "Started. Progress updates in one message; nothing is submitted.", progressFor: out.package };
  }
  // Package actions.
  const pkg = await db.applicationPackage.findFirst({ where: { id: cb.packageId, userId: r.userId } });
  if (!pkg) return { answer: "This application package is no longer available." };
  if (["superseded", "cancelled"].includes(pkg.status) && cb.action !== "status") return { answer: pkg.status === "superseded" ? "This package was replaced by a newer one." : "This package was cancelled." };
  if (REVISION_BOUND.has(cb.action) && cb.revision !== pkg.revision) {
    return { answer: "These documents changed since that message. Showing the latest.", reply: await statusReply(db, pkg, secret) };
  }
  switch (cb.action) {
    case "status": {
      const fresh = (await advancePackage(db, pkg.id, now))?.package ?? pkg;
      return { answer: "Latest status.", reply: await statusReply(db, fresh, secret) };
    }
    case "approve": {
      const res = await approvePackage(db, r.userId, pkg.id, cb.revision, now);
      if (res.ok) {
        // Best-effort automatic PDF preparation for the exact approved versions (0 AI calls).
        await ensurePackageBoundPdfs(db, storeFromEnv(), { userId: r.userId, packageId: pkg.id }).catch(() => undefined);
      }
      const latest = await db.applicationPackage.findUniqueOrThrow({ where: { id: pkg.id } });
      return { answer: res.ok ? "Package approved." : res.message.slice(0, 180), reply: res.ok ? await statusReply(db, latest, secret) : { text: res.message, keyboard: (await statusReply(db, latest, secret)).keyboard } };
    }
    case "m21_approve": {
      if (!m21AuthorizedApplyEnabled()) return { answer: "Authorized Quick Apply is currently disabled." };
      const m21 = readM21State(pkg);
      if (!m21?.snapshot) return { answer: "Complete application snapshot not ready yet; document-only approval cannot authorize submission." };
      const auth = await authorizeApplicationSnapshot(
        db,
        r.userId,
        pkg.id,
        {
          snapshotVersion: m21.snapshot.snapshotVersion,
          integrityHash: m21.snapshot.integrityHash,
          explicitCompleteApplicationApproval: true,
          channel: "telegram",
        },
        now,
      );
      const latest = await db.applicationPackage.findUniqueOrThrow({ where: { id: pkg.id } });
      return {
        answer: auth.ok ? "Complete application authorized." : auth.message.slice(0, 180),
        reply: await statusReply(db, latest, secret),
      };
    }
    case "m21_needs_improvement": {
      await invalidateM21Authorization(db, r.userId, pkg.id, "Owner selected 'Needs improvement' in Telegram.");
      const latest = await db.applicationPackage.findUniqueOrThrow({ where: { id: pkg.id } });
      return { answer: "Marked as needs improvement. Open ProRez on desktop to adjust.", reply: await statusReply(db, latest, secret) };
    }
    case "cancel": {
      const res = await cancelPackage(db, r.userId, pkg.id, now);
      return { answer: res.ok ? "Cancelled. Finished documents are kept." : res.message.slice(0, 180), refresh: pkg.id };
    }
    case "retry": {
      const res = await retryPackage(db, r.userId, pkg.id, now);
      return { answer: res.ok ? `Retrying: ${res.value.retried.join(", ")}.` : res.message.slice(0, 180), refresh: pkg.id };
    }
    case "regenerate":
      return { answer: "Confirm regeneration.", reply: { text: "Regenerate this package?\nThis starts a new résumé generation (new model calls) and its review" + (pkg.letterMode === "with_letter" ? ", plus a new cover letter" : "") + ". The current versions stay in the Studio; an approval of them is not carried over.", keyboard: confirmKeyboard(pkg, "regenerate_confirm", "Yes, regenerate", secret) } };
    case "regenerate_confirm": {
      const out = await requestPackage(db, r.userId, { jobId: pkg.jobId, letterMode: pkg.letterMode as "with_letter" | "resume_only", reuseDraft: false, source: "telegram", chatId: r.chatId, regenerate: { packageId: pkg.id, revision: cb.revision } }, now);
      if (out.kind === "blocked") return { answer: out.reason.slice(0, 180) };
      return out.kind === "started" ? { answer: "Regenerating.", progressFor: out.package, replaces: pkg.id } : { answer: "Showing the current package.", reply: await statusReply(db, out.package, secret) };
    }
    case "documents": {
      const queued = await queueDocuments(db, pkg, now, `req:${Math.floor(now.getTime() / 600_000)}`);
      return { answer: queued ? `Sending ${queued} PDF${queued === 1 ? "" : "s"}.` : "No documents to send yet (or already sent in the last few minutes)." };
    }
    case "open_employer": {
      const res = await recordEmployerOpened(db, r.userId, pkg.id, "telegram", now);
      if (!res.ok) return { answer: res.message.slice(0, 180) };
      const view = await packageView(db, pkg);
      return { answer: "Here's the employer's page.", back: { id: pkg.id, revision: pkg.revision }, reply: { text: handoffText(view, res.value.url), keyboard: { inline_keyboard: [...(res.value.url ? [[{ text: "Employer application ↗", url: res.value.url }]] : []), ...(packageKeyboard(view, secret, null).inline_keyboard.filter((row) => row.some((b) => "callback_data" in b && b.text === "I submitted it")))] } } };
    }
    case "desktop": {
      await setHandoffDevice(db, r.userId, pkg.id, "desktop");
      const link = studioLink(pkg.jobId);
      return { answer: "Open it on your computer.", back: { id: pkg.id, revision: pkg.revision }, reply: { text: link ? `Continue on your computer: open ${link} and sign in to ProRez there. The package, its documents and the employer link are on that page.\nThe link carries no access token: it only works once you're signed in.` : "Open ProRez on your computer and go to this job's Application page; the package is there." } };
    }
    case "submitted": {
      if (pkg.status !== "approved") return { answer: "Approve the package before recording a submission." };
      const view = await packageView(db, pkg);
      const today = await ownerToday(db, r.userId, now);
      return { answer: "Confirm the submission record.", reply: { text: `Record that you submitted the employer's form on ${today}, with résumé v${view.resume?.version ?? "?"}${view.letter && pkg.approvedCoverLetterId ? ` and cover letter v${view.letter.version}` : " and no cover letter"}?\nThose exact versions are then pinned to this application. Only confirm after you actually submitted it. If you sent other documents, record it in ProRez (Apply & track) instead.`, keyboard: confirmKeyboard(pkg, "submitted_confirm", "Yes, I submitted it", secret) } };
    }
    case "submitted_confirm": {
      const res = await recordPackageSubmitted(db, r.userId, pkg.id, cb.revision, await ownerToday(db, r.userId, now), now);
      return { answer: res.ok ? "Recorded as submitted." : res.message.slice(0, 180), refresh: pkg.id };
    }
  }
}

/** Runs an authorized tap, acknowledges it and queues any reply / the progress message. */
export async function answerQuickApplyCallback(db: PrismaClient, api: TelegramApi, resolution: QuickApplyResolution, updateId: number, signal?: AbortSignal, now = new Date()) {
  let answer = resolution.ok ? "Something went wrong. Please try again." : resolution.answer;
  if (resolution.ok) {
    try {
      const out = await runQuickApplyAction(db, resolution, now);
      answer = out.answer;
      if (telegramPanelV2()) await applyPanelV2(db, api, resolution, out, updateId, now, signal);
      else {
        if (out.reply) await enqueueNotification(db, { userId: resolution.userId, type: "command_reply", dedupeKey: `telegram-update:${updateId}`, text: out.reply.text, keyboard: out.reply.keyboard });
        if (out.progressFor) await queueProgressMessage(db, out.progressFor, now);
      }
    } catch (e) {
      console.error("[quick-apply] action failed", e instanceof Error ? e.message : String(e));
    }
  }
  await api.answerCallback(resolution.callbackId, answer, signal).catch(() => undefined);
  return answer;
}

/**
 * Panel v2: a tap edits the message it came from instead of adding a message. "Start" and "Regenerate" turn the tapped
 * message (the plan, or the old panel) into the package's panel; package actions redraw the panel in place. If the
 * edit is impossible (message deleted or too old), one silent message replaces it. The job alert is never edited.
 */
async function applyPanelV2(db: PrismaClient, api: TelegramApi, r: Extract<QuickApplyResolution, { ok: true }>, out: ActionOutcome, updateId: number, now: Date, signal?: AbortSignal) {
  const secret = callbackSecret();
  if (!secret) return;
  const tapped = r.cb.kind === "plan" ? null : r.messageId ?? null;
  let reply = out.reply;
  let panelOf: Package | null = null;
  if (out.progressFor) {
    panelOf = out.progressFor;
    reply = await statusReply(db, panelOf, secret);
    if (tapped !== null) {
      if (out.replaces) await db.applicationPackage.updateMany({ where: { id: out.replaces, progressMessageId: tapped }, data: { progressMessageId: null } });
      await db.applicationPackage.updateMany({ where: { id: panelOf.id }, data: { progressMessageId: tapped, progressHash: null } });
    }
  } else if (!reply && out.refresh) {
    panelOf = await db.applicationPackage.findUnique({ where: { id: out.refresh } });
    if (panelOf) reply = await statusReply(db, panelOf, secret);
  }
  if (!reply) return;
  let keyboard = reply.keyboard;
  if (out.back) keyboard = { inline_keyboard: [...(keyboard?.inline_keyboard ?? []), [{ text: "‹ Back to application", callback_data: packageCallback("status", out.back.id, out.back.revision, secret) }]] };
  if (tapped !== null) {
    try {
      await api.edit(r.chatId, tapped, reply.text, signal, keyboard ?? { inline_keyboard: [] });
      if (panelOf) await db.applicationPackage.updateMany({ where: { id: panelOf.id, progressMessageId: tapped }, data: { progressHash: hash(reply.text + JSON.stringify(keyboard ?? null)) } });
      return;
    } catch (e) {
      if (!isMessageGone(e)) console.error("[quick-apply] panel edit failed", e instanceof Error ? e.message : String(e));
      if (panelOf) await db.applicationPackage.updateMany({ where: { id: panelOf.id, progressMessageId: tapped }, data: { progressMessageId: null } });
    }
  }
  if (out.progressFor) { await queueProgressMessage(db, out.progressFor, now); return; }
  await enqueueNotification(db, { userId: r.userId, type: "command_reply", dedupeKey: `telegram-update:${updateId}`, text: reply.text, keyboard, silent: true });
}

async function scheduleFor(db: PrismaClient, userId: string, now: Date) {
  const master = await db.masterResume.findUnique({ where: { userId }, select: { letterPreferences: true } });
  if (!quickApplyPrefs(master?.letterPreferences).respectQuietHours) return now;
  const prefs = await db.notificationPreferences.findUnique({ where: { userId } });
  return prefs ? afterQuietHours(now, prefs) : now;
}

export async function queueProgressMessage(db: PrismaClient, pkg: Package, now: Date) {
  const secret = callbackSecret();
  if (!secret || !pkg.telegramChatId) return;
  const view = await packageView(db, pkg);
  const v2 = telegramPanelV2();
  // v2: a replacement panel (the old one was deleted) gets a fresh dedupe key; routine panels never ring the phone.
  await enqueueNotification(db, { userId: pkg.userId, type: "package_progress", dedupeKey: v2 && pkg.progressMessageId === null && pkg.progressHash !== null ? `package-panel:${pkg.id}:${now.getTime()}` : `package-progress:${pkg.id}`, jobId: pkg.jobId, text: v2 ? (await statusReply(db, pkg, secret)).text : progressText(view), keyboard: packageKeyboard(view, secret, studioLink(pkg.jobId)), extra: { packageId: pkg.id }, scheduledAt: v2 ? now : await scheduleFor(db, pkg.userId, now), silent: v2 });
}

async function queueDocuments(db: PrismaClient, pkg: Package, now: Date, bucket: string) {
  let n = 0;
  const scheduledAt = await scheduleFor(db, pkg.userId, now);
  for (const [kind, id, label] of [["resume", pkg.resumeId, "Tailored résumé"], ["cover_letter", pkg.letterMode === "with_letter" ? pkg.coverLetterId : null, "Cover letter"]] as const) {
    if (!id) continue;
    const version = kind === "resume" ? (await db.resumeArtifact.findUnique({ where: { id }, select: { version: true, approvedAt: true } })) : (await db.coverLetterArtifact.findUnique({ where: { id }, select: { version: true, approvedAt: true } }));
    if (await enqueueNotification(db, { userId: pkg.userId, type: "package_document", dedupeKey: `package-doc:${id}:${bucket}`, jobId: pkg.jobId, text: `${label} v${version?.version ?? "?"}${version?.approvedAt ? " (approved)" : " (draft, not approved)"}. Private: do not forward.`, extra: { packageId: pkg.id, artifactKind: kind, artifactId: id }, scheduledAt, silent: telegramPanelV2() })) n++;
  }
  return n;
}

const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

/** After an advance: edit the progress message, queue the ready (or failure) notice once, optionally the PDFs. */
async function notify(db: PrismaClient, api: TelegramApi | null, r: AdvanceResult, now: Date, signal?: AbortSignal) {
  const pkg = r.package;
  const secret = callbackSecret();
  if (!pkg.telegramChatId || !secret) return;
  // Revoked or changed pairing: nothing more is sent for this package.
  const link = await db.telegramConnection.findUnique({ where: { userId: pkg.userId }, select: { chatId: true } });
  if (!link || link.chatId !== pkg.telegramChatId) return;
  if (telegramPanelV2()) return notifyV2(db, api, pkg, secret, now, signal);
  const view = await packageView(db, pkg);
  const keyboard = packageKeyboard(view, secret, studioLink(pkg.jobId));
  if (api && pkg.progressMessageId) {
    const text = progressText(view);
    const h = hash(text + JSON.stringify(keyboard));
    if (h !== pkg.progressHash) {
      try {
        await api.edit(pkg.telegramChatId, pkg.progressMessageId, text, signal, keyboard);
        await db.applicationPackage.updateMany({ where: { id: pkg.id }, data: { progressHash: h } });
      } catch { /* best effort: the ready notice below is durable */ }
    }
  }
  const finalState = ["review_ready", "approved", "failed"].includes(pkg.status);
  if (finalState && pkg.readyNotifiedRevision === null) {
    const failed = pkg.status === "failed";
    await enqueueNotification(db, { userId: pkg.userId, type: "package_ready", dedupeKey: `package-${failed ? "failed" : "ready"}:${pkg.id}${pkg.retries ? `:r${pkg.retries}` : ""}`, jobId: pkg.jobId, text: failed ? progressText(view) : readyText(view), keyboard, extra: { packageId: pkg.id }, scheduledAt: await scheduleFor(db, pkg.userId, now) });
    await db.applicationPackage.updateMany({ where: { id: pkg.id, readyNotifiedRevision: null }, data: { readyNotifiedRevision: pkg.revision } });
    const master = await db.masterResume.findUnique({ where: { userId: pkg.userId }, select: { letterPreferences: true } });
    if (!failed && quickApplyPrefs(master?.letterPreferences).sendDocuments) await queueDocuments(db, pkg, now, "auto");
  }
}

/** Short notifying line for an outcome; the details and actions live in the panel. */
export function outcomePing(v: Awaited<ReturnType<typeof packageView>>): string {
  const p = v.package;
  const where = `${v.job.title} · ${v.job.company}`;
  if (p.status === "failed") return `Needs your attention: ${where} could not be prepared${p.error ? ` (${p.error.slice(0, 140)})` : ""}. Retry or open it from the application panel above.`;
  return `Ready for your review: ${where}. Scores, documents and actions are in the application panel above. Nothing has been sent to the employer.`;
}

/**
 * Panel v2 notify: the panel is edited in place (never notifies); one notifying line per outcome (ready or failed,
 * again after each retry). With no panel yet, the outcome message itself becomes the panel. PDFs go silently.
 */
async function notifyV2(db: PrismaClient, api: TelegramApi | null, pkg: Package, secret: Buffer, now: Date, signal?: AbortSignal) {
  const view = await packageView(db, pkg);
  const panel = statusReplyFromView(view, secret);
  if (api && pkg.progressMessageId) {
    const h = hash(panel.text + JSON.stringify(panel.keyboard ?? null));
    if (h !== pkg.progressHash) {
      try {
        await api.edit(pkg.telegramChatId!, pkg.progressMessageId, panel.text, signal, panel.keyboard ?? { inline_keyboard: [] });
        await db.applicationPackage.updateMany({ where: { id: pkg.id }, data: { progressHash: h } });
      } catch (e) {
        if (isMessageGone(e)) {
          // Deleted or no longer editable: forget it; a silent replacement panel is queued below.
          await db.applicationPackage.updateMany({ where: { id: pkg.id, progressMessageId: pkg.progressMessageId }, data: { progressMessageId: null, progressHash: h } });
          pkg = { ...pkg, progressMessageId: null, progressHash: h };
          if (!["review_ready", "approved", "failed"].includes(pkg.status) || pkg.readyNotifiedRevision !== null) await queueProgressMessage(db, pkg, now);
        }
      }
    }
  }
  const finalState = ["review_ready", "approved", "failed"].includes(pkg.status);
  if (!finalState || pkg.readyNotifiedRevision !== null) return;
  const failed = pkg.status === "failed";
  const key = `package-${failed ? "failed" : "ready"}:${pkg.id}:r${pkg.retries}`;
  if (pkg.progressMessageId) {
    await enqueueNotification(db, { userId: pkg.userId, type: "package_ready", dedupeKey: key, jobId: pkg.jobId, text: outcomePing(view), extra: { packageId: pkg.id }, scheduledAt: await scheduleFor(db, pkg.userId, now) });
  } else {
    // No panel exists (deleted, or prepared from the web): this notifying message becomes the panel.
    await enqueueNotification(db, { userId: pkg.userId, type: "package_progress", dedupeKey: key, jobId: pkg.jobId, text: panel.text, keyboard: panel.keyboard, extra: { packageId: pkg.id }, scheduledAt: await scheduleFor(db, pkg.userId, now) });
  }
  await db.applicationPackage.updateMany({ where: { id: pkg.id, readyNotifiedRevision: null }, data: { readyNotifiedRevision: pkg.revision } });
  const master = await db.masterResume.findUnique({ where: { userId: pkg.userId }, select: { letterPreferences: true } });
  if (!failed && quickApplyPrefs(master?.letterPreferences).sendDocuments) await queueDocuments(db, pkg, now, "auto");
}

/** One coordinator pass (worker): advance every claimable package, then notify. Model-free. */
export async function runPackageCoordinator(db: PrismaClient, owner: string, api: TelegramApi | null, now = new Date(), signal?: AbortSignal): Promise<number> {
  if (!quickApplyEnabled()) return 0;
  const ids = await claimPackages(db, owner, now, 10, { includePanelRedraw: Boolean(api) });
  // Failed packages whose failure notice never went out (crash between the two) are picked up once more.
  const unannounced = await db.applicationPackage.findMany({ where: { status: "failed", readyNotifiedRevision: null, telegramChatId: { not: null }, finishedAt: { gt: new Date(now.getTime() - 86_400_000) } }, select: { id: true }, take: 10 });
  for (const id of ids) {
    if (signal?.aborted) break;
    try {
      const r = await advancePackage(db, id, now);
      if (r && (
        r.changed || r.becameReady || r.invalidated || r.failed
        || r.package.status === "preparing"
        || r.package.readyNotifiedRevision === null
        || (r.package.progressMessageId !== null && r.package.progressHash === null)
      )) {
        await notify(db, api, r, now, signal);
      }
    } catch (e) {
      console.error("[quick-apply] coordinator step failed", id, e instanceof Error ? e.message : String(e));
    } finally {
      await releasePackage(db, owner, id);
    }
  }
  // Panel v2: approved, submitted or cancelled packages whose state changed (M20E or web action) get their panel redrawn once.
  // Narrow id-only projection avoids hydrating full package rows on idle coordinator passes (M20.1).
  if (telegramPanelV2() && api) {
    const stale = await db.applicationPackage.findMany({
      where: {
        status: { in: ["approved", "submitted", "cancelled"] },
        progressMessageId: { not: null },
        progressHash: null,
        telegramChatId: { not: null },
        ...(ids.length ? { id: { notIn: ids } } : {}),
      },
      select: { id: true },
      take: 10,
    });
    for (const { id } of stale) {
      const pkg = await db.applicationPackage.findUnique({ where: { id } });
      if (pkg) await notify(db, api, { package: pkg, becameReady: false, invalidated: false, failed: false }, now, signal).catch(() => undefined);
    }
  }
  for (const { id } of unannounced) {
    const pkg = await db.applicationPackage.findUnique({ where: { id } });
    if (pkg) await notify(db, api, { package: pkg, becameReady: false, invalidated: false, failed: true }, now, signal).catch(() => undefined);
  }
  return ids.length;
}

/** Outbox hook: remember the progress message so later passes edit it instead of sending new messages. */
export async function rememberProgressMessage(db: PrismaClient, row: { type: string; payload: unknown }, messageId: bigint) {
  if (row.type !== "package_progress") return;
  const packageId = (row.payload as { packageId?: unknown } | null)?.packageId;
  if (typeof packageId === "string") await db.applicationPackage.updateMany({ where: { id: packageId, progressMessageId: null }, data: { progressMessageId: messageId } });
}
