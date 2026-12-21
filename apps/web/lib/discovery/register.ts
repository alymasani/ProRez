/**
 * Registration of discovered boards (Milestone 3C) through the existing board
 * model and scheduling rule, so new boards enter the Milestone 3B worker queue
 * exactly like boards the user adds.
 *
 * Safety:
 * - One transaction; the candidate row is locked (SELECT … FOR UPDATE), so
 *   concurrent registrations of the same candidate serialise; uniqueness on
 *   (provider, board token), board URL, company domain and the candidate's
 *   registered board is the final backstop.
 * - Idempotent: a registered candidate returns its board; nothing new is made.
 * - An existing board (manual or discovered) is LINKED, never modified.
 * - A company is matched only by VERIFIED domain — never by name — so similar
 *   names are never merged; one company can own several boards.
 * - Automatic registration requires status `verified` (ownership evidence).
 *   Manual approval registers a canonical public source for the worker to check.
 *   It does not attach an unverified domain to a company.
 */
import type { PrismaClient } from "../generated/prisma/client";
import { canonicalBoardUrl, canonicalCareerUrl, isValidBoardToken, recognizeAtsUrl } from "../boards/board-url";
import { checkSiteUrl } from "./net";
import { isThirdPartyDomain } from "./links";
import { initialNextSyncAt } from "../boards/service";
import { classifyOverlap, describeOverlap, registeredOverlaps } from "../boards/overlaps";
import { POLL_INTERVAL } from "../boards/schema";
import { fail, prismaErrorCode, type MutationResult } from "../mutations/result";
import type { ManifestApproval } from "./manifest-review";
import { canManuallyApproveCandidate, isManifestCandidate, MANIFEST_REVIEW_MESSAGE } from "./manifest-policy";
import { canTransition, recordEvidence, upsertCandidate, type CandidateStatus } from "./candidates";
import { canadianCareerSources, directoryBoard } from "./source-directory";

export interface RegisterInput {
  candidateId: string;
  mode: "automatic" | "manual_approval";
  employerName?: string | null;
  now?: Date;
  manifestApproval?: ManifestApproval;
}

export async function registerCandidate(prisma: PrismaClient, input: RegisterInput): Promise<MutationResult<{ boardId: string; created: boolean }>> {
  const now = input.now ?? new Date();
  try {
    return await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "discovery_candidates" WHERE "id" = ${input.candidateId}::uuid FOR UPDATE`;
      if (locked.length === 0) return fail("not_found", "This candidate no longer exists.");
      const c = await tx.discoveryCandidate.findUniqueOrThrow({ where: { id: input.candidateId } });
      const status: CandidateStatus = c.status;

      if (status === "registered" && c.registeredBoardId) return { ok: true, value: { boardId: c.registeredBoardId, created: false } };
      const approval = input.manifestApproval;
      const manifest = isManifestCandidate(c.sourceConfig);
      if (approval && (input.mode !== "manual_approval" || !manifest || status !== "pending_review" ||
          approval.board.canonicalBoardUrl !== c.boardUrl || approval.board.region !== c.region)) {
        return fail("invalid_transition", MANIFEST_REVIEW_MESSAGE);
      }
      const allowed = input.mode === "automatic"
        ? !manifest && status === "verified"
        : canManuallyApproveCandidate(status);
      if (!allowed) {
        return fail("invalid_transition", input.mode === "automatic" ? "Only verified candidates are registered automatically." : `A ${status.replace("_", " ")} candidate cannot be approved.`);
      }

      if (input.mode === "manual_approval") {
        const url = checkSiteUrl(c.boardUrl);
        const ats = recognizeAtsUrl(c.boardUrl);
        const valid = url.ok && c.provider !== "manual" && c.provider !== "linkedin" && isValidBoardToken(c.boardToken, c.provider) &&
          (c.provider === "company_site"
            ? canonicalCareerUrl(c.boardUrl)?.token === c.boardToken && !isThirdPartyDomain(url.url.hostname)
            : c.boardUrl === canonicalBoardUrl(c.provider, c.boardToken, c.region === "eu" ? "eu" : null) ||
              (ats?.provider === c.provider && ats.boardToken === c.boardToken && ats.region === c.region));
        if (!valid) return fail("validation", "This source needs a valid public careers page or ATS board URL.");
      }

      // Same source under another identity (e.g. an equivalent careers-page URL):
      // never register it twice; the reviewer links it as a duplicate instead.
      const sameSource = (await registeredOverlaps(tx, { ...c, employerName: c.companyName })).find((o) => o.kind === "confirmed_duplicate" &&
        !(o.other.provider === c.provider && o.other.boardToken === c.boardToken));
      if (sameSource) return fail("duplicate", `${describeOverlap(sameSource)} Mark this candidate as its duplicate instead.`);

      // Equivalent board already registered: link it, change nothing on it.
      const existing = await tx.employerBoard.findUnique({ where: { provider_boardToken: { provider: c.provider, boardToken: c.boardToken } }, select: { id: true, region: true } });
      if (existing && existing.region !== c.region) return fail("duplicate", "A distinct board region already uses this provider and token.");
      if (existing) {
        await tx.discoveryCandidate.update({ where: { id: c.id }, data: {
          status: "registered", registeredBoardId: existing.id, statusReason: "Already registered.",
          nextAttemptAt: null, validatingUntil: null, approvedAt: now, updatedAt: now,
        } });
        await recordEvidence(tx, c.id, { type: "existing_board", status: "validated", observedAt: now, metadata: { boardId: existing.id } });
        return { ok: true, value: { boardId: existing.id, created: false } };
      }

      const verifiedDomain = approval?.companyDomain ?? (status === "verified" || c.ownershipVerifiedAt ? c.companyDomain : null);
      const employerName = (input.employerName?.trim() || c.companyName?.trim() || c.boardToken).slice(0, 120);

      // Company by verified domain only; created if new. Never merged by name.
      // INSERT … ON CONFLICT is atomic: concurrent registrations of two boards
      // of the same company (verified in parallel) share one company row.
      // (Prisma's upsert is read-then-insert and races on the unique domain.)
      let company: { id: string } | null = null;
      if (verifiedDomain) {
        await tx.$executeRaw`
          INSERT INTO "companies" ("id", "name", "domain", "origin", "created_at", "updated_at")
          VALUES (gen_random_uuid(), ${employerName}, ${verifiedDomain}, 'discovered', ${now}, ${now})
          ON CONFLICT ("domain") DO NOTHING`;
        company = await tx.company.findUniqueOrThrow({ where: { domain: verifiedDomain }, select: { id: true } });
      }

      const board = await tx.employerBoard.create({
        data: {
          provider: c.provider,
          boardToken: c.boardToken,
          region: c.region,
          boardUrl: c.boardUrl,
          employerName,
          enabled: true,
          pollIntervalMinutes: approval?.minPollMinutes ?? POLL_INTERVAL.default,
          origin: "discovered",
          companyId: company?.id ?? null,
          locale: c.locale,
          extractionStrategy: c.extractionStrategy ?? (c.provider === "workday" ? "workday_cxs" : c.provider === "company_site" ? null : "ats_api"),
          sourceConfig: approval ? {
            canadianCareerManifest: true,
            minPollMinutes: approval.minPollMinutes,
            maxRequestsPerSync: approval.maxRequestsPerSync,
            verifiedAt: now.toISOString(),
          } : manifest ? { manualCanadianSource: true } : c.sourceConfig ?? undefined,
          nextSyncAt: initialNextSyncAt(true, false, approval ? new Date(now.getTime() + approval.minPollMinutes * 60_000) : now),
        },
        select: { id: true },
      });
      await tx.discoveryCandidate.update({
        where: { id: c.id },
        data: {
          status: "registered",
          registeredBoardId: board.id,
          statusReason: approval ? "Registered after career manifest ownership and access review." :
            input.mode === "automatic" ? "Registered automatically after ownership verification." : "Approved by you.",
          ...(approval ? {
            companyDomain: verifiedDomain, lastVerifiedAt: now, boardVerifiedAt: now, identityVerifiedAt: now,
            ownershipVerifiedAt: now, postingCount: approval.postingCount,
          } : {}),
          nextAttemptAt: null,
          validatingUntil: null,
          approvedAt: now,
          updatedAt: now,
        },
      });
      if (approval) {
        for (const evidence of approval.evidence) await recordEvidence(tx, c.id, evidence);
      } else if (input.mode === "manual_approval") {
        await recordEvidence(tx, c.id, { type: "manual_review", status: "validated", dedupeKey: "manual_review|approved", observedAt: now, metadata: { decision: "approved", employerName } });
      }
      return { ok: true, value: { boardId: board.id, created: true } };
    });
  } catch (error) {
    // A concurrent registration won the race on a unique constraint: link to its board.
    if (prismaErrorCode(error) === "P2002") {
      const c = await prisma.discoveryCandidate.findUnique({ where: { id: input.candidateId } });
      const board = c ? await prisma.employerBoard.findUnique({ where: { provider_boardToken: { provider: c.provider, boardToken: c.boardToken } }, select: { id: true, region: true } }) : null;
      if (c && board && c.region === board.region) {
        await prisma.discoveryCandidate.updateMany({ where: { id: c.id, status: { not: "registered" } }, data: { status: "registered", registeredBoardId: board.id, statusReason: "Already registered." } });
        return { ok: true, value: { boardId: board.id, created: false } };
      }
    }
    throw error;
  }
}

/** Make a directory entry approvable even if this instance hasn't staged the manifest. */
export async function approveDirectorySource(prisma: PrismaClient, sourceId: string) {
  const source = canadianCareerSources.find(({ id }) => id === sourceId);
  if (!source) return fail("not_found", "This directory source no longer exists.");
  const recognized = directoryBoard(source);
  if (!recognized) return fail("validation", "This source is available as a link.");
  const now = new Date();
  const candidate = await prisma.$transaction(async (tx) => {
    const row = await upsertCandidate(tx, {
      recognized, discoveredUrl: source.url, source: "manual", now, preserveExisting: true,
    });
    if (row.isNew) {
      await tx.discoveryCandidate.update({ where: { id: row.id }, data: {
        companyName: source.employer,
        status: "pending_review",
        statusReason: "Found in the Canadian career source directory.",
        sourceConfig: { canadianCareerManifest: true },
      } });
    }
    const stored = await tx.discoveryCandidate.findUniqueOrThrow({ where: { id: row.id }, select: { region: true } });
    if (stored.region !== recognized.region) return null;
    await tx.discoveryEvidence.createMany({
      data: {
        candidateId: row.id, type: "manual_review", status: "unvalidated", sourceUrl: source.researchEvidenceUrl,
        dedupeKey: `career_manifest|${source.id}`, observedAt: now, metadata: { source_id: source.id },
      },
      skipDuplicates: true,
    });
    return row;
  });
  if (!candidate) return fail("duplicate", "A distinct board region already uses this provider and token.");
  return registerCandidate(prisma, { candidateId: candidate.id, mode: "manual_approval", now });
}

export async function rejectCandidate(prisma: PrismaClient, candidateId: string, reason: string, now = new Date()): Promise<MutationResult<{ id: string }>> {
  const c = await prisma.discoveryCandidate.findUnique({ where: { id: candidateId }, select: { status: true, sourceConfig: true } });
  if (!c) return fail("not_found", "This candidate no longer exists.");
  if (!canTransition(c.status as CandidateStatus, "rejected")) return fail("invalid_transition", `A ${c.status.replace("_", " ")} candidate cannot be rejected.`);
  await prisma.$transaction(async (tx) => {
    await tx.discoveryCandidate.updateMany({ where: { id: candidateId, status: c.status }, data: { status: "rejected", statusReason: reason.slice(0, 300) || "Rejected by you." } });
    await recordEvidence(tx, candidateId, { type: "manual_review", status: "validated", dedupeKey: "manual_review|rejected", observedAt: now, metadata: { decision: "rejected", reason } });
  });
  return { ok: true, value: { id: candidateId } };
}

/** Queues a candidate for verification again (re-validate). */
export async function requeueCandidate(prisma: PrismaClient, candidateId: string, now = new Date()): Promise<MutationResult<{ id: string }>> {
  const c = await prisma.discoveryCandidate.findUnique({ where: { id: candidateId }, select: { status: true, sourceConfig: true } });
  if (!c) return fail("not_found", "This candidate no longer exists.");
  if (isManifestCandidate(c.sourceConfig)) return fail("invalid_transition", MANIFEST_REVIEW_MESSAGE);
  if (!canTransition(c.status as CandidateStatus, "discovered")) return fail("invalid_transition", `A ${c.status.replace("_", " ")} candidate cannot be re-validated.`);
  await prisma.discoveryCandidate.updateMany({ where: { id: candidateId, status: c.status }, data: { status: "discovered", attempts: 0, nextAttemptAt: now, statusReason: "Queued for re-validation." } });
  return { ok: true, value: { id: candidateId } };
}

/**
 * Resolves a candidate as a duplicate of an already registered board: the
 * candidate is rejected with the link recorded as evidence. Nothing is deleted
 * and the board is untouched. Only a board the checker actually relates to the
 * candidate can be chosen, so this cannot link arbitrary records. Idempotent.
 */
export async function markCandidateDuplicate(prisma: PrismaClient, candidateId: string, boardId: string, now = new Date()): Promise<MutationResult<{ id: string; boardId: string }>> {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "discovery_candidates" WHERE "id" = ${candidateId}::uuid FOR UPDATE`;
    if (locked.length === 0) return fail("not_found", "This candidate no longer exists.");
    const c = await tx.discoveryCandidate.findUniqueOrThrow({ where: { id: candidateId } });
    const board = await tx.employerBoard.findUnique({ where: { id: boardId }, select: { id: true, provider: true, boardToken: true, region: true, boardUrl: true, employerName: true } });
    if (!board) return fail("not_found", "That board no longer exists.");
    const prior = await tx.discoveryEvidence.findUnique({ where: { candidateId_dedupeKey: { candidateId, dedupeKey: "manual_review|duplicate" } }, select: { metadata: true } });
    if (c.status === "rejected" && (prior?.metadata as { duplicateOfBoardId?: string } | null)?.duplicateOfBoardId === boardId) {
      return { ok: true, value: { id: candidateId, boardId } };
    }
    if (c.registeredBoardId === boardId) return { ok: true, value: { id: candidateId, boardId } };
    if (!canTransition(c.status as CandidateStatus, "rejected")) return fail("invalid_transition", `A ${c.status.replace("_", " ")} candidate cannot be marked as a duplicate.`);
    const kind = classifyOverlap({ ...c, employerName: c.companyName }, board);
    if (!kind || kind === "same_employer_distinct_board") return fail("validation", "That board is not the same source as this candidate.");
    const reason = `Duplicate of ${board.employerName} (${board.boardUrl}).`;
    await tx.discoveryCandidate.update({ where: { id: candidateId }, data: { status: "rejected", statusReason: reason, nextAttemptAt: null, validatingUntil: null } });
    await recordEvidence(tx, candidateId, { type: "manual_review", status: "validated", dedupeKey: "manual_review|duplicate", observedAt: now,
      metadata: { decision: "duplicate", duplicateOfBoardId: board.id, overlap: kind, reason } });
    return { ok: true, value: { id: candidateId, boardId } };
  });
}
