/**
 * Cross-source decision for one LinkedIn job, on top of the intake duplicate classifier (lib/jobs/duplicates.ts).
 *
 *   already_linked  this LinkedIn job id is already recorded            → refresh last-seen only
 *   attach          same ATS posting / employer URL (exact), or same company + title + location (likely)
 *                   with no conflicting requisition or term              → one job, LinkedIn added as a source
 *   review          a possible match (same company + title elsewhere, similar title), or a likely match with a
 *                   conflicting requisition id or term                   → nothing created; the owner decides
 *   create          no match and enough metadata (title and company)   → a new canonical job, primary source LinkedIn
 *   skip            not enough metadata to identify the job (link only, or non-Canadian location)
 *
 * Distinct requisitions are never merged on title similarity alone.
 */
import { buildDedupeKey } from "../dedupe";
import { classifyDuplicates, type DuplicateCandidate, type DuplicateMatch, type DuplicateProbe } from "../duplicates";
import type { NormalizedLinkedInJob } from "./normalize";

export type LinkedInDecision =
  | { action: "already_linked"; jobId: string }
  | { action: "attach"; jobId: string; reason: string }
  | { action: "review"; candidates: DuplicateMatch[]; reason: string }
  | { action: "create" }
  | { action: "skip"; reason: string };

const REQ = /\b(?:R|REQ|JR|JOB)[-#\s]?\d{3,8}\b|\(\s*\d{4,8}\s*\)/i;
const req = (t: string) => t.match(REQ)?.[0].replace(/\W/g, "").toUpperCase() ?? null;
const termOf = (t: string) => t.match(/\b(winter|spring|summer|fall|autumn)\s*(20\d{2})\b/i)?.slice(1).join(" ").toLowerCase() ?? null;

export function linkedinProbe(n: NormalizedLinkedInJob): DuplicateProbe | null {
  if (!n.title || !n.company) return null;
  return { canonicalUrl: n.external?.canonical ?? null, ats: n.external?.ats ?? null, company: n.company, title: n.title, location: n.location, dedupeKey: buildDedupeKey(n.company, n.title, n.location) };
}

export function decideLinkedIn(n: NormalizedLinkedInJob, linkedJobId: string | null, candidates: readonly DuplicateCandidate[]): LinkedInDecision {
  if (linkedJobId) return { action: "already_linked", jobId: linkedJobId };
  const probe = linkedinProbe(n);
  if (!probe) return { action: "skip", reason: "The alert did not include both a title and a company; paste the job's details or its employer link." };
  if (n.locationText && !n.location && !/remote/i.test(n.locationText)) return { action: "skip", reason: `Outside Canada or unrecognised location ("${n.locationText}").` };
  const matches = classifyDuplicates(probe, candidates);
  const exact = matches.find((m) => m.strength === "exact");
  if (exact) return { action: "attach", jobId: exact.jobId, reason: exact.reasons.map((r) => r.message).join(" ") };
  const likely = matches.filter((m) => m.strength === "likely");
  if (likely.length === 1) {
    const m = likely[0];
    const a = req(n.title!), b = req(m.title);
    if (a && b && a !== b) return { action: "review", candidates: [m], reason: `Same title but different requisition ids (${a} vs ${b}).` };
    const ta = termOf(n.title!), tb = termOf(m.title);
    if (ta && tb && ta !== tb) return { action: "review", candidates: [m], reason: `Same title but different terms (${ta} vs ${tb}).` };
    return { action: "attach", jobId: m.jobId, reason: "Same company, title and location as a job ProRez already tracks." };
  }
  if (likely.length > 1) return { action: "review", candidates: likely, reason: "More than one tracked job has this company, title and location." };
  if (matches.length) return { action: "review", candidates: matches, reason: "A similar job at this company is already tracked (different location or wording)." };
  return { action: "create" };
}
