import type { Prisma, PrismaClient } from "../generated/prisma/client";
import type { AtsProvider } from "../types";

export const MANIFEST_REVIEW_MESSAGE = "Use Board discovery to approve this career manifest candidate.";

export function canManuallyApproveCandidate(status: string): boolean {
  return ["discovered", "validating", "pending_review", "verified", "unsupported", "rejected"].includes(status);
}

export function isManualManifestBoard(config: unknown): boolean {
  return !!config && typeof config === "object" && "manualCanadianSource" in config && config.manualCanadianSource === true;
}

/** The initial rollout uses documented read-only posting APIs. */
export function supportsManifestSync(provider: AtsProvider): boolean {
  return provider === "greenhouse" || provider === "lever" || provider === "ashby" || provider === "smartrecruiters";
}

export function isManifestCandidate(config: unknown): boolean {
  return !!config && typeof config === "object" && "canadianCareerManifest" in config && config.canadianCareerManifest === true;
}

export function manifestPollFloor(config: unknown): number | null {
  if (!isManifestCandidate(config) || !config || typeof config !== "object" || !("minPollMinutes" in config)) return null;
  const minutes = config.minPollMinutes;
  return typeof minutes === "number" && Number.isInteger(minutes) && minutes >= 360 && minutes <= 10_080 ? minutes : null;
}

export function manifestRequestLimit(config: unknown): number {
  if (!config || typeof config !== "object" || !("maxRequestsPerSync" in config)) return 0;
  const requests = config.maxRequestsPerSync;
  return typeof requests === "number" && Number.isInteger(requests) && requests >= 1 && requests <= 170 ? requests : 0;
}

/** Earliest request after the admission check or the most recent board sync. */
export function manifestNextAllowedAt(config: unknown, lastCheckedAt: Date | null): Date | null {
  const floor = manifestPollFloor(config);
  if (!floor || !config || typeof config !== "object" || !("verifiedAt" in config) || typeof config.verifiedAt !== "string") return null;
  const checked = Math.max(Date.parse(config.verifiedAt), lastCheckedAt?.getTime() ?? 0);
  const retry = "retryNotBefore" in config && typeof config.retryNotBefore === "string" ? Date.parse(config.retryNotBefore) : NaN;
  return Number.isFinite(checked) ? new Date(Math.max(checked + floor * 60_000, Number.isFinite(retry) ? retry : 0)) : null;
}

export async function requiresManifestReview(db: PrismaClient | Prisma.TransactionClient, provider: AtsProvider, boardToken: string): Promise<boolean> {
  const row = await db.discoveryCandidate.findUnique({
    where: { provider_boardToken: { provider, boardToken } },
    select: { sourceConfig: true, registeredBoard: { select: { sourceConfig: true } } },
  });
  return !!row && isManifestCandidate(row.sourceConfig) &&
    (!row.registeredBoard || isManifestCandidate(row.registeredBoard.sourceConfig));
}
