/**
 * LinkedIn discovery ingestion (Workstream C). Bounded (≤50 items), idempotent and deterministic: no model call, no
 * network. Each item becomes, at most, one SourceObservation on the canonical job (provenance), under the same intake
 * lock as manual submissions, so a LinkedIn sighting and an employer-board posting of one opportunity stay one job:
 * one recommendation, one notification, one package, one application.
 *
 * Reads: one lookup of already-linked LinkedIn ids, and the intake duplicate candidates (same employer URL/ATS posting
 * or same company, ≤50 rows) per item. Writes: targeted inserts and one last-seen update batch.
 */
import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "../../generated/prisma/client";
import { reevaluateJobsInTx } from "../../matching/persist";
import { buildDedupeKey } from "../dedupe";
import { JOB_INTAKE_LOCK_KEY, loadCandidates } from "../service";
import { decideLinkedIn, linkedinProbe, type LinkedInDecision } from "./decide";
import { normalizeLinkedIn, type NormalizedLinkedInJob } from "./normalize";
import { LINKEDIN_MAX_ITEMS, type LinkedInItem } from "./parse";
import { diagnoseCoverage, type CoverageDiagnosis } from "../coverage/diagnose";
import { recognizeAtsUrl } from "../../boards/board-url";
import { recordEvidence, upsertCandidate } from "../../discovery/candidates";

export const LINKEDIN_SOURCE_ID = "src-linkedin";
export const linkedinDiscoveryEnabled = (env: Record<string, string | undefined> = process.env) => env.PROREZ_LINKEDIN_DISCOVERY === "on";

const SENIOR = /\b(?:senior|sr\.?|staff|principal|lead|manager|director|architect|head of)\b|\b(?:II|III|IV)\b/;

export interface IngestOutcome { jobId: string | null; linkedinJobId: string; title: string | null; company: string | null; decision: LinkedInDecision["action"]; reason: string; applicationMethod: NormalizedLinkedInJob["applicationMethod"]; coverage?: Pick<CoverageDiagnosis, "reason" | "area" | "detail" | "predicted"> & { sourceProposed: boolean } }
export interface IngestResult { outcomes: IngestOutcome[]; created: number; attached: number; refreshed: number; review: number; skipped: number; sourcesProposed: number; dryRun: boolean }

type Via = "alert_email" | "pasted_link" | "script";

function payload(n: NormalizedLinkedInJob, via: Via, now: Date, coverage?: IngestOutcome["coverage"]): Prisma.InputJsonValue {
  return {
    kind: "linkedin", via, importedAt: now.toISOString(), provenance: n.provenance, applicationMethod: n.applicationMethod, locationText: n.locationText, externalUrl: n.external?.canonical ?? null,
    ...(coverage ? { coverage: { reason: coverage.reason, area: coverage.area, detail: coverage.detail.slice(0, 300), predicted: coverage.predicted, sourceProposed: coverage.sourceProposed, checkedAt: now.toISOString() } } : {}),
  };
}

export async function ingestLinkedIn(prisma: PrismaClient, items: readonly LinkedInItem[], opts: { now?: Date; via?: Via; dryRun?: boolean; externalUrls?: Record<string, string> } = {}): Promise<IngestResult> {
  const now = opts.now ?? new Date();
  const via = opts.via ?? "pasted_link";
  const batch = items.slice(0, LINKEDIN_MAX_ITEMS);
  const result: IngestResult = { outcomes: [], created: 0, attached: 0, refreshed: 0, review: 0, skipped: 0, sourcesProposed: 0, dryRun: !!opts.dryRun };
  if (!batch.length) return result;

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${JOB_INTAKE_LOCK_KEY})`;
    const linked = await tx.sourceObservation.findMany({ where: { sourceId: LINKEDIN_SOURCE_ID, externalId: { in: batch.map((i) => i.jobId) } }, select: { id: true, jobId: true, externalId: true } });
    const linkedBy = new Map(linked.map((o) => [o.externalId!, o]));
    const refresh: string[] = [];
    const evaluate: string[] = [];

    for (const item of batch) {
      const n = normalizeLinkedIn(item, opts.externalUrls?.[item.jobId] ?? null);
      const base: Omit<IngestOutcome, "jobId" | "decision" | "reason"> = { linkedinJobId: item.jobId, title: n.title, company: n.company, applicationMethod: n.applicationMethod };
      if (n.title && SENIOR.test(n.title) && !linkedBy.has(item.jobId)) {
        result.skipped++; result.outcomes.push({ ...base, jobId: null, decision: "skip", reason: "Senior or lead role (outside entry-level discovery)." }); continue;
      }
      const probe = linkedinProbe(n);
      const candidates = probe ? await loadCandidates(tx, probe) : [];
      const d = decideLinkedIn(n, linkedBy.get(item.jobId)?.jobId ?? null, candidates);
      // Coverage (C17/C19): with a verified employer destination, why did employer discovery miss it (state before this import)?
      let coverage: IngestOutcome["coverage"];
      if (n.external && d.action !== "already_linked" && d.action !== "skip") {
        const diag = await diagnoseCoverage(tx, { externalUrl: n.external.original, title: n.title, company: n.company, locationText: n.locationText, seenAt: now });
        let sourceProposed = false;
        const recognized = diag.proposeSource ? recognizeAtsUrl(n.external.original) : null;
        if (recognized && !opts.dryRun) {
          // C18: propose the career site to the existing discovery workflow (verify → register or review); idempotent per board.
          const cand = await upsertCandidate(tx, { recognized, discoveredUrl: recognized.canonicalBoardUrl, source: "manual", now, preserveExisting: true });
          await recordEvidence(tx, cand.id, { type: "routed_to_ats", status: "unvalidated", sourceUrl: n.external.canonical, dedupeKey: `linkedin|${item.jobId}`, metadata: { via: "linkedin", linkedinJobId: item.jobId, reason: diag.reason }, observedAt: now });
          sourceProposed = true;
          if (cand.isNew) result.sourcesProposed++;
        }
        coverage = { reason: diag.reason, area: diag.area, detail: diag.detail, predicted: diag.predicted, sourceProposed };
        base.coverage = coverage;
      }
      switch (d.action) {
        case "already_linked":
          refresh.push(linkedBy.get(item.jobId)!.id); result.refreshed++;
          result.outcomes.push({ ...base, jobId: d.jobId, decision: d.action, reason: "Already tracked from LinkedIn; last seen updated." });
          break;
        case "skip":
          result.skipped++; result.outcomes.push({ ...base, jobId: null, decision: d.action, reason: d.reason });
          break;
        case "review":
          result.review++; result.outcomes.push({ ...base, jobId: d.candidates[0]?.jobId ?? null, decision: d.action, reason: d.reason });
          break;
        case "attach": {
          if (!opts.dryRun) {
            await tx.sourceObservation.create({ data: { jobId: d.jobId, sourceId: LINKEDIN_SOURCE_ID, externalId: item.jobId, sourceUrl: item.url, canonicalUrl: item.url, rawTitle: n.title, payload: payload(n, via, now, coverage), firstSeenAt: now, lastSeenAt: now } });
            await tx.jobEvent.create({ data: { jobId: d.jobId, type: "sighting_added", toValue: item.url, message: `Also listed on LinkedIn (${d.reason})`, occurredAt: now } });
          }
          linkedBy.set(item.jobId, { id: "pending", jobId: d.jobId, externalId: item.jobId });
          result.attached++; result.outcomes.push({ ...base, jobId: d.jobId, decision: d.action, reason: d.reason });
          break;
        }
        case "create": {
          const id = `job-${randomUUID()}`;
          if (!opts.dryRun) {
            const jobType = n.jobType ?? "junior";
            await tx.jobPosting.create({ data: {
              id, dedupeKey: buildDedupeKey(n.company!, n.title!, n.location), company: n.company!, title: n.title!, jobType, term: n.term, disciplines: [],
              summary: "", description: null, responsibilities: [], qualifications: [],
              // The employer's own posting is preferred as the destination when the owner supplied it; else the LinkedIn page.
              postingUrl: n.external?.original ?? item.url, firstDiscoveredAt: now, discoveryStatus: "discovered", origin: "automatic", primarySourceId: LINKEDIN_SOURCE_ID,
              notes: "", createdAt: now,
              locations: { create: n.location ? [{ position: 0, ...n.location }] : [] },
              observations: { create: [
                { sourceId: LINKEDIN_SOURCE_ID, externalId: item.jobId, sourceUrl: item.url, canonicalUrl: item.url, rawTitle: n.title, payload: payload(n, via, now, coverage), firstSeenAt: now, lastSeenAt: now },
                ...(n.external ? [{ sourceId: "src-manual", sourceUrl: n.external.original, canonicalUrl: n.external.canonical, atsProvider: n.external.ats?.provider ?? null, atsBoardToken: n.external.ats?.boardToken ?? null, atsPostingId: n.external.ats?.postingId ?? null, rawTitle: n.title, firstSeenAt: now, lastSeenAt: now }] : []),
              ] },
              events: { create: { type: "created", toValue: "discovered", message: `Discovered through LinkedIn (${via.replace("_", " ")}). Job type ${n.jobType ? "inferred from the title" : "unknown (defaulted to junior until details are added)"}; no description yet.`, occurredAt: now } },
            } });
            evaluate.push(id);
          }
          linkedBy.set(item.jobId, { id: "pending", jobId: id, externalId: item.jobId });
          result.created++; result.outcomes.push({ ...base, jobId: opts.dryRun ? null : id, decision: d.action, reason: "New opportunity not tracked by any other source." });
          break;
        }
      }
    }
    if (opts.dryRun) return;
    if (refresh.length) await tx.sourceObservation.updateMany({ where: { id: { in: refresh } }, data: { lastSeenAt: now } });
    if (evaluate.length) await reevaluateJobsInTx(tx, { jobIds: evaluate });
    await tx.jobSource.updateMany({ where: { id: LINKEDIN_SOURCE_ID }, data: { lastCheckedAt: now, integrationStatus: "connected" } });
  }, { timeout: 60_000 });
  return result;
}

export interface LinkedInCoverage {
  linkedinOnly: number; both: number; otherOnly: number;
  /** LinkedIn-only jobs that match at least one enabled search profile (eligible or needs review). */
  relevantLinkedinOnly: number;
  lastImportAt: string | null; sourceStatus: string | null;
  /** Why employer discovery missed LinkedIn opportunities with a verified ATS destination (C19), by reason code. */
  missReasons: Record<string, number>;
}

/** Source coverage in one aggregate query (counts only; no job rows leave the database). */
export async function linkedinCoverage(prisma: PrismaClient): Promise<LinkedInCoverage> {
  const [row] = await prisma.$queryRaw<{ li_only: bigint; both: bigint; other_only: bigint; relevant: bigint }[]>`
    WITH s AS (
      SELECT job_id, bool_or(source_id = ${LINKEDIN_SOURCE_ID}) AS li, bool_or(source_id <> ${LINKEDIN_SOURCE_ID}) AS other
      FROM source_observations GROUP BY job_id
    )
    SELECT count(*) FILTER (WHERE li AND NOT other) AS li_only,
           count(*) FILTER (WHERE li AND other) AS both,
           count(*) FILTER (WHERE other AND NOT li) AS other_only,
           count(*) FILTER (WHERE li AND NOT other AND EXISTS (SELECT 1 FROM job_profile_matches m WHERE m.job_id = s.job_id)) AS relevant
    FROM s`;
  const reasons = await prisma.$queryRaw<{ reason: string; n: bigint }[]>`
    SELECT payload->'coverage'->>'reason' AS reason, count(*) AS n FROM source_observations
    WHERE source_id = ${LINKEDIN_SOURCE_ID} AND payload ? 'coverage' GROUP BY 1`;
  const src = await prisma.jobSource.findUnique({ where: { id: LINKEDIN_SOURCE_ID }, select: { lastCheckedAt: true, integrationStatus: true } });
  return { linkedinOnly: Number(row?.li_only ?? 0), both: Number(row?.both ?? 0), otherOnly: Number(row?.other_only ?? 0), relevantLinkedinOnly: Number(row?.relevant ?? 0), lastImportAt: src?.lastCheckedAt?.toISOString() ?? null, sourceStatus: src?.integrationStatus ?? null, missReasons: Object.fromEntries(reasons.filter((r) => r.reason).map((r) => [r.reason, Number(r.n)])) };
}
