/**
 * Offline verification of `quickApply.notifyBlockers` using the Telegram message recorder (`recordTelegram`).
 * Verifies:
 * - Default off: silent panel updates only (0 notifying alerts).
 * - Enabled: 1 notifying alert per distinct actionable blocker (`authentication`, `captcha`, `consent`,
 *   `unresolved_answers`, `unsupported_controls`).
 * - Persistent deduplication across worker restarts and across calendar days for unchanged blockers.
 * - Existing application panel edited in place silently; routine progress never notifies.
 * - Zero live Telegram API calls and 0 model calls.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalStore } from "@/lib/documents/store";
import type { FieldDescriptor } from "@/lib/autofill/protocol";
import { recordAssistState } from "@/lib/quick-apply/assist";
import { notifyActionableBlocker } from "@/lib/quick-apply/blockers";
import { buildApplicationSnapshot, runPackagePortalPreflight, saveApplicationSnapshot } from "@/lib/quick-apply/m21";
import { runPackageCoordinator } from "@/lib/quick-apply/telegram";
import type { InlineKeyboard, TelegramApi } from "@/lib/telegram/api";
import { deliverNotifications } from "@/lib/telegram/outbox";
import { recordTelegram } from "@/lib/telegram/recorder";
import { createTestPrisma, truncateAll } from "./helpers";
import { seedApprovedPackage, seedOwner } from "./m20-seed";

const db = createTestPrisma();
const dir = mkdtempSync(join(tmpdir(), "prorez-tg-blockers-"));
const store = createLocalStore(dir);

afterAll(async () => {
  await db.$disconnect();
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(async () => {
  await truncateAll(db);
  process.env.PROREZ_QUICK_APPLY = "on";
  process.env.PROREZ_TELEGRAM_PANEL = "v2";
  process.env.PROREZ_QUICK_APPLY_SECRET = "test-secret-for-blockers-1234567890";
});

function fakeChat() {
  const msgs = new Map<number, { id: number; text: string; silent: boolean }>();
  let nextId = 800;
  // Pre-seed an existing persistent application panel message (id=700).
  msgs.set(700, { id: 700, text: "Application package approved", silent: true });
  const api: TelegramApi = {
    updates: vi.fn(),
    getMe: vi.fn(),
    answerCallback: vi.fn().mockResolvedValue(undefined),
    send: vi.fn(async (_c: bigint, text: string, _s?: AbortSignal, _k?: InlineKeyboard, opts?: { silent?: boolean }) => {
      const id = ++nextId;
      msgs.set(id, { id, text, silent: !!opts?.silent });
      return BigInt(id);
    }),
    edit: vi.fn(async (_c: bigint, messageId: bigint, text: string) => {
      msgs.set(Number(messageId), { id: Number(messageId), text, silent: true });
    }),
    sendDocument: vi.fn(),
  };
  const rec = recordTelegram(api);
  return { rec, api: rec.api, msgs };
}

async function seedLinkedPackage(notifyBlockers: boolean) {
  const userId = await seedOwner(db);
  await db.masterResume.update({
    where: { userId },
    data: { letterPreferences: { quickApply: { notifyBlockers } } },
  });
  await db.telegramConnection.create({
    data: { userId, chatId: BigInt(999), telegramUserId: BigInt(999), linkedAt: new Date() },
  });
  const seeded = await seedApprovedPackage(db, store, { userId, postingId: "7700001" });
  await db.applicationPackage.update({
    where: { id: seeded.packageId },
    data: {
      telegramChatId: BigInt(999),
      progressMessageId: BigInt(700),
      progressHash: "initial-hash",
      readyNotifiedRevision: 1,
    },
  });
  return { userId, seeded };
}

const field = (over: Partial<FieldDescriptor>): FieldDescriptor => ({
  id: "f0",
  control: "text",
  label: "First Name",
  labels: {},
  name: null,
  domId: null,
  autocomplete: null,
  section: null,
  options: [],
  required: true,
  maxLength: null,
  hasValue: false,
  currentValue: null,
  providerKey: null,
  repeat: null,
  accept: null,
  ...over,
});

describe("Telegram blocker notifications (quickApply.notifyBlockers)", () => {
  it("keeps routine and blocker panel updates silent when notifyBlockers is off", async () => {
    const { userId, seeded } = await seedLinkedPackage(false);
    const c = fakeChat();

    await recordAssistState(db, userId, seeded.packageId, { state: "authentication_required", reason: "SSO login" });
    await runPackageCoordinator(db, "worker-a", c.api);
    await deliverNotifications(db, c.api, "worker-a");

    expect(c.rec.counts().notifying).toBe(0);
    expect(c.rec.counts().edit).toBe(1);
    expect(c.msgs.get(700)?.text).toMatch(/sign-in needed/i);
  });

  it("notifies once per distinct blocker, deduplicates persistently across restarts/days, keeps routine progress silent, and distinguishes all 5 blocker kinds", async () => {
    const { userId, seeded } = await seedLinkedPackage(true);
    const c = fakeChat();
    const day1 = new Date("2026-12-14T10:00:00Z");
    const day2 = new Date("2026-12-15T10:00:00Z");

    // 1. Authentication blocker -> 1 notifying message + silent panel edit
    c.rec.mark("auth_1");
    await recordAssistState(db, userId, seeded.packageId, { state: "authentication_required", reason: "Employer SSO" }, day1);
    await runPackageCoordinator(db, "worker-1", c.api, day1);
    await deliverNotifications(db, c.api, "worker-1", day1);
    expect(c.rec.counts("auth_1")).toMatchObject({ notifying: 1, edit: 1 });
    const authMsg = [...c.msgs.values()].at(-1)!.text;
    expect(authMsg).toMatch(/Sign-in or verification required/i);
    expect(authMsg).toMatch(/never asks for passwords/i);

    // 2. Routine progress (paused -> form_ready) -> 0 notifying messages, silent panel edits only
    c.rec.mark("routine");
    await recordAssistState(db, userId, seeded.packageId, { state: "paused", event: "paused" }, day1);
    await recordAssistState(db, userId, seeded.packageId, { state: "form_ready", event: "resumed" }, day1);
    await runPackageCoordinator(db, "worker-1", c.api, day1);
    await deliverNotifications(db, c.api, "worker-1", day1);
    expect(c.rec.counts("routine").notifying).toBe(0);
    expect(c.rec.counts("routine").edit).toBe(1);

    // 3. Same authentication blocker after simulated worker restart + next calendar day -> 0 new notifications!
    c.rec.mark("auth_repeat_after_restart");
    await recordAssistState(db, userId, seeded.packageId, { state: "authentication_required", reason: "Employer SSO" }, day2);
    await runPackageCoordinator(db, "worker-2-restarted", c.api, day2);
    await deliverNotifications(db, c.api, "worker-2-restarted", day2);
    expect(c.rec.counts("auth_repeat_after_restart").notifying).toBe(0);
    expect(c.rec.counts("auth_repeat_after_restart").edit).toBe(1);

    // 4. Distinct blocker: CAPTCHA -> 1 notifying message
    c.rec.mark("captcha");
    await recordAssistState(db, userId, seeded.packageId, { state: "human_intervention_required", reason: "hCaptcha challenge" }, day2);
    await runPackageCoordinator(db, "worker-2-restarted", c.api, day2);
    await deliverNotifications(db, c.api, "worker-2-restarted", day2);
    expect(c.rec.counts("captcha").notifying).toBe(1);
    expect([...c.msgs.values()].at(-1)!.text).toMatch(/CAPTCHA or security check required/i);

    // 5. Distinct M21 snapshot blockers: consent, unresolved_answers, unsupported_controls
    const pkg = await db.applicationPackage.findUniqueOrThrow({ where: { id: seeded.packageId } });
    const resume = await db.resumeArtifact.findUniqueOrThrow({ where: { id: pkg.approvedResumeId! }, select: { id: true, version: true, contentHash: true } });
    const baseDocs = {
      resumeId: resume.id,
      resumeVersion: resume.version,
      resumeHash: resume.contentHash!,
      resumeFileSha256: createHash("sha256").update(seeded.resumePdf).digest("hex"),
      coverLetterId: null,
      coverLetterVersion: null,
      coverLetterHash: null,
      coverLetterFileSha256: null,
    };

    // 5a. Consent blocker via snapshot
    c.rec.mark("consent");
    const preConsent = await runPackagePortalPreflight(db, userId, seeded.jobId, {
      scannedFields: [
        field({ id: "f0", label: "First Name" }),
        field({ id: "f1", label: "I certify that the information provided is true.", control: "checkbox" }),
      ],
    });
    const snapConsent = buildApplicationSnapshot({
      userId, packageId: pkg.id, packageRevision: pkg.revision, applicationId: pkg.applicationId, jobId: pkg.jobId,
      company: "Acme Robotics", documents: baseDocs, preflight: preConsent!,
    });
    await saveApplicationSnapshot(db, userId, pkg.id, snapConsent, day2);
    await deliverNotifications(db, c.api, "worker-2-restarted", day2);
    expect(c.rec.counts("consent").notifying).toBe(1);
    expect([...c.msgs.values()].at(-1)!.text).toMatch(/Sensitive or consent questions/i);

    // 5b. Unresolved answers blocker via snapshot
    c.rec.mark("unresolved_answers");
    const preUnresolved = await runPackagePortalPreflight(db, userId, seeded.jobId, {
      scannedFields: [
        field({ id: "f0", label: "First Name" }),
        field({ id: "f1", label: "Why do you want to work at Acme Robotics?", control: "textarea", required: true }),
      ],
    });
    const snapUnresolved = buildApplicationSnapshot({
      previousVersion: snapConsent.snapshotVersion,
      userId, packageId: pkg.id, packageRevision: pkg.revision, applicationId: pkg.applicationId, jobId: pkg.jobId,
      company: "Acme Robotics", documents: baseDocs, preflight: preUnresolved!,
    });
    await saveApplicationSnapshot(db, userId, pkg.id, snapUnresolved, day2);
    await deliverNotifications(db, c.api, "worker-2-restarted", day2);
    expect(c.rec.counts("unresolved_answers").notifying).toBe(1);
    expect([...c.msgs.values()].at(-1)!.text).toMatch(/Unresolved application questions/i);

    // 5c. Unsupported controls blocker (direct + deduplicated on repeat)
    c.rec.mark("unsupported_controls");
    const r1 = await notifyActionableBlocker(db, pkg, { kind: "unsupported_controls", subkind: "dynamic_combobox", items: ["Location"] }, { now: day2 });
    const r2 = await notifyActionableBlocker(db, pkg, { kind: "unsupported_controls", subkind: "dynamic_combobox", items: ["Location"] }, { now: day2 });
    expect(r1.notified).toBe(true);
    expect(r2.notified).toBe(false);
    await deliverNotifications(db, c.api, "worker-2-restarted", day2);
    expect(c.rec.counts("unsupported_controls").notifying).toBe(1);
    expect([...c.msgs.values()].at(-1)!.text).toMatch(/Unsupported form controls/i);

    // Total across all 5 distinct blockers: exactly 5 notifying messages, 0 duplicate sendMessage alerts
    expect(c.rec.counts().notifying).toBe(5);
    expect(c.rec.calls.filter((x) => x.op === "sendMessage" && x.duplicateOf !== null)).toHaveLength(0);
  });
});
