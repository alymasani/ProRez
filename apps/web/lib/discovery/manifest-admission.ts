import type { HttpTransport } from "../ats/http";
import { recognizeAtsUrl } from "../boards/board-url";
import type { PrismaClient } from "../generated/prisma/client";
import { fail, type MutationResult } from "../mutations/result";
import { recordEvidence } from "./candidates";
import { isManifestCandidate, supportsManifestSync } from "./manifest-policy";
import { approvedManifestReviewSchema, verifyManifestRow, type ManifestVerification } from "./manifest-review";
import { registerCandidate } from "./register";

const OBSERVATION_PREFIX = "career_manifest|";

export async function recordManifestReviewFailure(
  prisma: PrismaClient,
  input: { candidateId: string; status: "pending_review" | "unsupported"; verification: ManifestVerification; reviewer: string; policyUrl: string; nextAttemptAt: Date | null },
) {
  const { candidateId, status, verification, reviewer, policyUrl, nextAttemptAt } = input;
  const checkedAt = new Date(verification.verifiedAt);
  await prisma.$transaction(async (tx) => {
    const saved = await tx.discoveryCandidate.updateMany({
      where: { id: candidateId, status, OR: [{ lastVerifiedAt: null }, { lastVerifiedAt: { lte: checkedAt } }] },
      data: { statusReason: verification.reason.slice(0, 300), lastVerifiedAt: checkedAt, nextAttemptAt, attempts: { increment: 1 } },
    });
    if (saved.count) await recordEvidence(tx, candidateId, {
      type: "manual_review", status: "failed", sourceUrl: verification.proofUrl ?? policyUrl,
      dedupeKey: "career_manifest|last_attempt", observedAt: checkedAt,
      metadata: {
        ...verification, excluded: Object.fromEntries(verification.excluded ?? []),
        nextAttemptAt: nextAttemptAt?.toISOString(), reviewer,
      },
    });
  });
}

export async function approveManifestCandidate(
  prisma: PrismaClient,
  candidateId: string,
  form: FormData,
  transport: HttpTransport,
): Promise<MutationResult<{ boardId: string; created: boolean }>> {
  if (form.get("attested") !== "on") return fail("validation", "Confirm that the cited permission covers automated polling and storing job descriptions.");
  const candidate = await prisma.discoveryCandidate.findUnique({
    where: { id: candidateId },
    include: {
      evidence: {
        where: { type: "manual_review", status: "unvalidated", dedupeKey: { startsWith: OBSERVATION_PREFIX } },
        orderBy: [{ observedAt: "desc" }, { id: "asc" }], take: 1,
      },
    },
  });
  if (!candidate) return fail("not_found", "This candidate no longer exists.");
  if (candidate.status === "registered" && candidate.registeredBoardId && isManifestCandidate(candidate.sourceConfig)) {
    return { ok: true, value: { boardId: candidate.registeredBoardId, created: false } };
  }
  const board = recognizeAtsUrl(candidate.boardUrl);
  const sourceId = candidate.evidence[0]?.dedupeKey.slice(OBSERVATION_PREFIX.length);
  if (!isManifestCandidate(candidate.sourceConfig) || candidate.status !== "pending_review" || !sourceId ||
      !board || !supportsManifestSync(board.provider) || board.provider !== candidate.provider ||
      board.boardToken !== candidate.boardToken || board.region !== candidate.region) {
    return fail("invalid_transition", "This candidate is not eligible for the manifest approval form.");
  }

  const now = new Date();
  if (candidate.nextAttemptAt && candidate.nextAttemptAt > now) {
    return fail("invalid_transition", `The next review check is available after ${candidate.nextAttemptAt.toISOString()}.`);
  }
  const field = (name: string) => {
    const value = form.get(name);
    return typeof value === "string" ? value.trim() : "";
  };
  const review = approvedManifestReviewSchema.safeParse({
    sourceId,
    access: "approved",
    canonicalBoardUrl: candidate.boardUrl,
    officialDomain: field("officialDomain"),
    officialCareersUrl: field("officialCareersUrl"),
    reviewer: field("reviewer"),
    reviewedAt: now.toISOString(),
    policyEvidenceUrls: [field("policyUrl")],
    accessBasis: field("accessBasis"),
    minPollMinutes: Number(field("minPollMinutes")),
    maxRequestsPerSync: Number(field("maxRequestsPerSync")),
  });
  if (!review.success) {
    const errors = review.error.issues.map((issue) => [issue.path[0] === "policyEvidenceUrls" ? "policyUrl" : String(issue.path[0]), issue.message]);
    return fail("validation", "Check the ownership and access evidence fields.", { fieldErrors: Object.fromEntries(errors) });
  }

  const result = await verifyManifestRow({ recognized: board, source: { company_name: candidate.companyName ?? "" } }, review.data, { transport, now });
  if (result.approval) return registerCandidate(prisma, { candidateId, mode: "manual_approval", manifestApproval: result.approval });
  const retryMs = result.verification.retryAfterMs;
  const nextAttemptAt = result.verification.status === "fetch_failed"
    ? new Date(Date.now() + (retryMs === undefined ? 60 * 60_000 : Math.max(60_000, Math.min(retryMs, 365 * 86_400_000))))
    : null;
  await recordManifestReviewFailure(prisma, {
    candidateId, status: candidate.status, verification: result.verification,
    reviewer: review.data.reviewer, policyUrl: review.data.policyEvidenceUrls[0], nextAttemptAt,
  });
  return fail("validation", result.verification.reason);
}
