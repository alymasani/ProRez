/**
 * Employer-board registry persistence. Registering or enabling a real board
 * schedules it for the background worker immediately (next_sync_at = now);
 * disabling unschedules it. Demo boards are never scheduled.
 */
import type { PrismaClient } from "../generated/prisma/client";
import { fail, prismaErrorCode, type MutationResult } from "../mutations/result";
import { toEmployerBoard } from "../repositories/prisma-mappers";
import type { EmployerBoard } from "../types";
import type { ParsedBoard } from "./schema";
import { MANIFEST_REVIEW_MESSAGE, manifestNextAllowedAt, manifestPollFloor, requiresManifestReview } from "../discovery/manifest-policy";
import { POLL_INTERVAL } from "./schema";
import { describeOverlap, registeredOverlaps } from "./overlaps";

const DUPLICATE = "This board is already registered.";

/**
 * The single scheduling rule for new and re-enabled boards (Milestone 3B):
 * real, enabled boards are due immediately; disabled and demo boards are not
 * scheduled. Discovery registration (lib/discovery/register.ts) uses it too.
 */
export function initialNextSyncAt(enabled: boolean, isDemo: boolean, now: Date = new Date()): Date | null {
  return enabled && !isDemo ? now : null;
}

export async function createBoard(
  prisma: PrismaClient,
  board: ParsedBoard,
  options: { isDemo?: boolean } = {},
): Promise<MutationResult<EmployerBoard>> {
  try {
    if (!options.isDemo && await requiresManifestReview(prisma, board.provider, board.boardToken)) {
      return fail("invalid_transition", MANIFEST_REVIEW_MESSAGE);
    }
    const isDemo = options.isDemo ?? false;
    const same = (await registeredOverlaps(prisma, board)).find((o) => o.kind === "confirmed_duplicate");
    if (same) {
      const exact = same.other.provider === board.provider && same.other.boardToken === board.boardToken;
      return fail("duplicate", exact ? DUPLICATE : describeOverlap(same), { fieldErrors: { boardToken: DUPLICATE } });
    }
    const row = await prisma.employerBoard.create({
      data: { ...board, region: board.region ?? null, isDemo, nextSyncAt: initialNextSyncAt(board.enabled, isDemo) },
    });
    return { ok: true, value: toEmployerBoard(row) };
  } catch (error) {
    if (prismaErrorCode(error) === "P2002") return fail("duplicate", DUPLICATE, { fieldErrors: { boardToken: DUPLICATE } });
    throw error;
  }
}

export async function setBoardEnabled(
  prisma: PrismaClient,
  id: string,
  enabled: boolean,
): Promise<MutationResult<EmployerBoard>> {
  const current = await prisma.employerBoard.findUnique({ where: { id }, select: { isDemo: true, sourceConfig: true, lastCheckedAt: true } });
  if (!current) return fail("not_found", "This board no longer exists.");
  // Enabling (re)schedules now — this is also how a board paused by a
  // configuration error is resumed; disabling stops automatic syncs.
  const now = new Date();
  const floor = manifestNextAllowedAt(current.sourceConfig, current.lastCheckedAt);
  const next = floor && floor > now ? floor : now;
  const updated = await prisma.employerBoard.updateMany({
    where: { id },
    data: { enabled, nextSyncAt: initialNextSyncAt(enabled, current.isDemo, next) },
  });
  if (updated.count === 0) return fail("not_found", "This board no longer exists.");
  return { ok: true, value: toEmployerBoard(await prisma.employerBoard.findUniqueOrThrow({ where: { id } })) };
}

/** Observations keep their source and the candidate returns to manual review. */
export async function deleteBoard(prisma: PrismaClient, id: string): Promise<MutationResult<{ id: string }>> {
  const [, deleted] = await prisma.$transaction([
    prisma.discoveryCandidate.updateMany({
      where: { registeredBoardId: id },
      data: {
        status: "pending_review", registeredBoardId: null, approvedAt: null,
        statusReason: "The board was removed and can be approved again.",
      },
    }),
    prisma.employerBoard.deleteMany({ where: { id } }),
  ]);
  return deleted.count === 0 ? fail("not_found", "This board no longer exists.") : { ok: true, value: { id } };
}

export interface BoardEdit {
  employerName: string;
  pollIntervalMinutes: number;
}

/**
 * Edits a board's display name and check interval. Identity (provider, token,
 * region, URL) is deliberately not editable: sightings, sync history and the
 * discovery link all hang off it, so a different source is a new board.
 * The schedule is kept; the new interval applies from the next sync.
 */
export async function updateBoard(prisma: PrismaClient, id: string, input: unknown): Promise<MutationResult<EmployerBoard>> {
  const raw = (input ?? {}) as Record<string, unknown>;
  const keys = Object.keys(raw).filter((k) => k !== "employerName" && k !== "pollIntervalMinutes");
  if (keys.length) return fail("validation", `These fields cannot be edited: ${keys.join(", ")}. Register a new board for a different source.`);
  const employerName = typeof raw.employerName === "string" ? raw.employerName.trim() : "";
  const poll = raw.pollIntervalMinutes;
  const fieldErrors: Record<string, string> = {};
  if (!employerName) fieldErrors.employerName = "Enter the employer's name.";
  else if (employerName.length > 120) fieldErrors.employerName = "Keep the name under 120 characters.";
  const current = await prisma.employerBoard.findUnique({ where: { id }, select: { sourceConfig: true, isDemo: true } });
  if (!current) return fail("not_found", "This board no longer exists.");
  const floor = Math.max(POLL_INTERVAL.min, manifestPollFloor(current.sourceConfig) ?? 0);
  if (typeof poll !== "number" || !Number.isInteger(poll) || poll < floor || poll > POLL_INTERVAL.max) {
    fieldErrors.pollIntervalMinutes = floor > POLL_INTERVAL.min
      ? `This source's access review allows checks no more often than every ${floor} minutes.`
      : `Choose between ${POLL_INTERVAL.min} minutes and 7 days.`;
  }
  if (Object.keys(fieldErrors).length) return fail("validation", "Please fix the highlighted fields.", { fieldErrors });
  const updated = await prisma.employerBoard.updateMany({ where: { id }, data: { employerName, pollIntervalMinutes: poll as number } });
  if (updated.count === 0) return fail("not_found", "This board no longer exists.");
  return { ok: true, value: toEmployerBoard(await prisma.employerBoard.findUniqueOrThrow({ where: { id } })) };
}
