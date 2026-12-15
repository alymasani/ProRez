/**
 * Telegram callback data for Quick Apply (≤ 64 bytes, no personal data, no document content, no tokens).
 *
 *   q:<outbox id>             Quick Apply on a job alert: shows what will happen (no model call).
 *   Q<l><r>:<outbox id>       Start: l = 1 with cover letter / 0 résumé only; r = n new résumé / e existing draft.
 *   P<a>:<package>:<rev>:<tag> A package action; package = 32 hex (UUID without dashes), rev = package revision
 *                             (base 36), tag = HMAC-SHA256 over "a:package:rev" (10 base64url chars).
 *
 * Alert-scoped callbacks are authorized like the existing Save/Dismiss buttons (the outbox row must be an alert sent
 * to the linked owner). Package callbacks are additionally signed, so a forged or edited payload never reaches a
 * package; the revision makes an old button (e.g. Approve on a superseded résumé) fail closed.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

export const PACKAGE_ACTIONS = {
  v: "status", a: "approve", c: "cancel", r: "retry", g: "regenerate", G: "regenerate_confirm",
  d: "documents", o: "open_employer", w: "desktop", s: "submitted", S: "submitted_confirm",
  A: "m21_approve", N: "m21_needs_improvement",
} as const;
export type PackageAction = (typeof PACKAGE_ACTIONS)[keyof typeof PACKAGE_ACTIONS];
const ACTION_CODE = Object.fromEntries(Object.entries(PACKAGE_ACTIONS).map(([k, v]) => [v, k])) as Record<PackageAction, string>;

/** Actions that must act on exactly the documents/snapshot the message showed. */
export const REVISION_BOUND: ReadonlySet<PackageAction> = new Set([
  "approve", "regenerate_confirm", "documents", "submitted_confirm", "m21_approve", "m21_needs_improvement",
]);

export type QuickApplyCallback =
  | { kind: "plan"; outboxId: string }
  | { kind: "start"; outboxId: string; letter: boolean; reuse: boolean }
  | { kind: "package"; action: PackageAction; packageId: string; revision: number };

/** Signing key: PROREZ_QUICK_APPLY_SECRET, else derived from the bot token (never the token itself). */
export function callbackSecret(env: Readonly<Record<string, string | undefined>> = process.env): Buffer | null {
  const own = env.PROREZ_QUICK_APPLY_SECRET?.trim();
  if (own && own.length >= 16) return createHash("sha256").update(`prorez-m19:${own}`).digest();
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  return token ? createHash("sha256").update(`prorez-m19-callback:${token}`).digest() : null;
}

const compact = (uuid: string) => uuid.replaceAll("-", "");
const expand = (hex: string) => `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
const tag = (secret: Buffer, body: string) => createHmac("sha256", secret).update(body).digest("base64url").slice(0, 10);

export function packageCallback(action: PackageAction, packageId: string, revision: number, secret: Buffer): string {
  const body = `${ACTION_CODE[action]}:${compact(packageId)}:${revision.toString(36)}`;
  return `P${body}:${tag(secret, body)}`;
}

export const planCallback = (outboxId: string) => `q:${outboxId}`;
export const startCallback = (outboxId: string, letter: boolean, reuse: boolean) => `Q${letter ? 1 : 0}${reuse ? "e" : "n"}:${outboxId}`;

const PLAN = new RegExp(`^q:(${UUID})$`);
const START = new RegExp(`^Q([01])([ne]):(${UUID})$`);
const PKG = /^P([A-Za-z]):([0-9a-f]{32}):([0-9a-z]{1,6}):([A-Za-z0-9_-]{10})$/;

/** Parses and verifies; null for anything unrecognised, tampered or unsigned. */
export function parseQuickApplyCallback(data: string | undefined, secret: Buffer | null): QuickApplyCallback | null {
  const d = data ?? "";
  if (d.length > 64) return null;
  let m = PLAN.exec(d);
  if (m) return { kind: "plan", outboxId: m[1] };
  m = START.exec(d);
  if (m) return { kind: "start", outboxId: m[3], letter: m[1] === "1", reuse: m[2] === "e" };
  m = PKG.exec(d);
  if (!m || !secret) return null;
  const action = PACKAGE_ACTIONS[m[1] as keyof typeof PACKAGE_ACTIONS];
  if (!action) return null;
  const expected = Buffer.from(tag(secret, `${m[1]}:${m[2]}:${m[3]}`));
  const given = Buffer.from(m[4]);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const revision = Number.parseInt(m[3], 36);
  if (!Number.isSafeInteger(revision) || revision < 1) return null;
  return { kind: "package", action, packageId: expand(m[2]), revision };
}

/** True for data this module owns (so the existing job-action parser is not consulted). */
export const isQuickApplyData = (data: string | undefined) => /^(?:q:|Q[01][ne]:|P[A-Za-z]:)/.test(data ?? "");
