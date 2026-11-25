import "dotenv/config";
import { extname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { PrismaClient } from "../lib/generated/prisma/client";
import { createPrismaClient } from "../lib/db/client";
import { createFetchTransport } from "../lib/ats/http";
import { classifyManifest, compareManifestRegistry, parseCareerManifest, readManifestFile, stageManifestRows, type ManifestRow } from "../lib/discovery/career-manifest";
import { approvedReviewsForRows, parseManifestReviews, verifyManifestRow, type ManifestVerification } from "../lib/discovery/manifest-review";
import { isManifestCandidate } from "../lib/discovery/manifest-policy";
import { recordManifestReviewFailure } from "../lib/discovery/manifest-admission";
import { SITE_USER_AGENT } from "../lib/discovery/net";
import { registerCandidate } from "../lib/discovery/register";
import { resolveDataSource } from "../lib/repositories/source";

const usage = "Usage: npm run discovery -- career-manifest <file.json|file.csv> [--dry-run | --verify-only | --apply] [--approved-only] [--with-registry] [--reviews <file>] [--limit <1–25>] [--offset <0–5000>]";

export async function runCareerManifest(args: string[]) {
  const [file, ...flags] = args;
  const format = extname(file ?? "").toLowerCase();
  if (format !== ".json" && format !== ".csv") throw new Error(usage);

  const options = new Set<string>();
  let reviewFile: string | undefined;
  let limit = 5;
  let offset = 0;
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i];
    if (options.has(flag)) throw new Error(`Repeated option ${flag}. ${usage}`);
    options.add(flag);
    if (flag === "--reviews") {
      reviewFile = flags[++i];
      if (!reviewFile || reviewFile.startsWith("--")) throw new Error(usage);
    } else if (flag === "--limit") {
      limit = Number(flags[++i]);
      if (!Number.isInteger(limit) || limit < 1 || limit > 25) throw new Error(usage);
    } else if (flag === "--offset") {
      offset = Number(flags[++i]);
      if (!Number.isInteger(offset) || offset < 0 || offset > 5000) throw new Error(usage);
    } else if (!["--dry-run", "--verify-only", "--apply", "--approved-only", "--with-registry"].includes(flag)) {
      throw new Error(`Unknown option ${flag}. ${usage}`);
    }
  }
  if (["--dry-run", "--verify-only", "--apply"].filter((flag) => options.has(flag)).length > 1) throw new Error(usage);
  const apply = options.has("--apply");
  const approvedOnly = options.has("--approved-only");
  const verify = options.has("--verify-only") || (apply && approvedOnly);
  if ((reviewFile && !verify) || (verify && !reviewFile) || (approvedOnly && !verify)) throw new Error(usage);

  const raw = parseCareerManifest(await readManifestFile(file), format === ".json" ? "json" : "csv");
  const rows = classifyManifest(raw);
  const now = new Date();
  const reviews = reviewFile ? parseManifestReviews(await readManifestFile(reviewFile), now) : new Map();
  const ids = new Set(rows.flatMap((row) => row.source?.source_id ?? []));
  for (const id of reviews.keys()) if (!ids.has(id)) throw new Error(`Review source ID ${id} is absent from the manifest.`);
  const withRegistry = apply || options.has("--with-registry");
  let prisma: PrismaClient | null = null;
  try {
    if (withRegistry) {
      if (resolveDataSource(process.env) !== "database") throw new Error("Registry access needs PROREZ_DATA_SOURCE=database.");
      prisma = createPrismaClient(process.env.DATABASE_URL ?? "");
      await compareManifestRegistry(prisma, rows);
    }
    const checks = new Map<number, ManifestVerification>();
    const selected = approvedReviewsForRows(rows, reviews).slice(offset, offset + limit);
    const approved: ManifestRow[] = [];
    const approvals = new Map<number, NonNullable<Awaited<ReturnType<typeof verifyManifestRow>>["approval"]>>();
    const transport = createFetchTransport(fetch, SITE_USER_AGENT);
    let deferredUntil: Date | undefined;
    for (const row of selected) {
      const review = reviews.get(row.source.source_id)!;
      const candidate = row.candidateId && prisma ? await prisma.discoveryCandidate.findUnique({
        where: { id: row.candidateId }, select: { sourceConfig: true, status: true, nextAttemptAt: true },
      }) : null;
      const status = candidate?.status;
      const reviewableStatus = status === "pending_review" || status === "unsupported" ? status : null;
      if (candidate && (!isManifestCandidate(candidate.sourceConfig) || !reviewableStatus)) continue;
      if (candidate?.nextAttemptAt && candidate.nextAttemptAt > new Date()) continue;
      if (review.access === "approved" && deferredUntil) continue;
      const { verification, approval } = await verifyManifestRow(row, review, { transport, now: new Date() });
      checks.set(row.row, verification);
      if (approval) {
        approved.push(row);
        approvals.set(row.row, approval);
      }
      if (review.access === "approved") await delay(1000);
      if (verification.retryAfterMs !== undefined) {
        deferredUntil = new Date(Date.now() + Math.max(60_000, Math.min(verification.retryAfterMs, 365 * 86_400_000)));
      }
      if (apply && prisma && row.candidateId && reviewableStatus && !approval) {
        const nextAttemptAt = verification.status === "fetch_failed" ? (deferredUntil ?? new Date(Date.now() + 60 * 60_000)) : null;
        await recordManifestReviewFailure(prisma, {
          candidateId: row.candidateId, status: reviewableStatus, verification,
          reviewer: review.reviewer, policyUrl: review.policyEvidenceUrls[0], nextAttemptAt,
        });
      }
    }
    const staged = apply && prisma ? await stageManifestRows(prisma, approvedOnly ? approved : rows, now) : null;
    let inserted = 0;
    let linked = 0;
    const registrationErrors = new Map<number, string>();
    if (apply && prisma) {
      for (const row of approved) {
        if (!row.candidateId) continue;
        const result = await registerCandidate(prisma, { candidateId: row.candidateId, mode: "manual_approval", manifestApproval: approvals.get(row.row) });
        if (!result.ok) {
          registrationErrors.set(row.row, result.message);
          continue;
        }
        row.boardId = result.value.boardId;
        if (result.value.created) inserted++;
        else linked++;
      }
    }

    const reportRows = rows.map((row) => {
      const check = checks.get(row.row);
      return {
        ...row,
        access: row.disposition === "already_registered" ? "existing_registry" : reviews.get(row.source?.source_id)?.access ?? "unknown",
        verification: check ? { ...check, excluded: Object.fromEntries(check.excluded ?? []) } : null,
        registrationError: registrationErrors.get(row.row),
      };
    });
    const tally = (values: string[]) => {
      const counts = new Map<string, number>();
      for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
      return Object.fromEntries(counts);
    };
    const eligibleJobs = [...checks.values()].flatMap((check) => check.eligibleJobs ?? []);
    const valid = rows.flatMap((row) => row.source ?? []);
    const summary = {
      rows: rows.length,
      uniqueCareerUrls: new Set(valid.map((source) => source.careers_url)).size,
      apparentEmployerLabels: new Set(valid.map((source) => source.company_name)).size,
      ownershipResearchUrlMissing: valid.filter((source) => !source.ownership_evidence_url).length,
      byInputCategory: tally(valid.map((source) => source.source_type)),
      byGeography: tally(valid.map((source) => source.geographic_relevance)),
      byProvider: tally(valid.map((source) => source.ats_provider)),
      byResearchState: tally(valid.map((source) => source.verification_status)),
      byDisposition: tally(rows.map((row) => row.disposition)),
      byAccess: tally(reportRows.map((row) => row.access)),
      byVerification: tally([...checks.values()].map((check) => check.status)),
      eligibleForReview: rows.filter((row) => row.disposition === "pending_evidence").length,
      registeredBoardMatches: withRegistry ? new Set(rows.flatMap((row) => row.disposition === "already_registered" && row.boardId ? [row.boardId] : [])).size : null,
      verificationBatch: verify ? { offset, limit, selected: selected.length, attempted: checks.size, deferredUntil: deferredUntil?.toISOString() ?? null } : null,
      verifiedLiveBoards: [...checks.values()].filter((check) => check.livePostingCount !== undefined).length,
      eligibleJobsObserved: checks.size && [...checks.values()].some((check) => check.livePostingCount !== undefined) ? eligibleJobs.length : null,
      eligibleJobsByGeography: tally(eligibleJobs.map((job) => job.geography)),
      eligibleJobsByType: tally(eligibleJobs.map((job) => job.jobType)),
      staged, approved: approved.length, inserted, linked, updatedBoards: 0, registrationErrors: registrationErrors.size,
    };
    console.log(JSON.stringify({ mode: apply ? "apply" : verify ? "verify-only" : "dry-run", registryChecked: withRegistry, summary, sources: reportRows }, null, 2));
    if (registrationErrors.size > 0) process.exitCode = 1;
  } finally {
    await prisma?.$disconnect();
  }
}
