/**
 * Read-only classification of the board registry and the "Needs attention"
 * discovery queue. Pure: callers load rows; nothing is written. Used by
 * `npm run board-audit` and covered by unit tests.
 *
 * Each queue item gets exactly ONE primary category (first match wins, in the
 * order of PRIMARY_ORDER), so the category counts sum to the total. Overlap
 * flags (secondary) are reported separately and may overlap the primary
 * categories; they are never added to the total.
 */
import { checkSiteUrl } from "../discovery/net";
import { findOverlaps, type OverlapKind, type SourceIdentity } from "./overlaps";

export interface AuditBoard extends SourceIdentity { id: string; employerName: string }
export interface AuditCandidate extends SourceIdentity {
  id: string;
  status: string;
  statusReason: string | null;
  companyName: string | null;
  source: string;
  attempts: number;
  ownershipVerifiedAt: Date | null;
  boardVerifiedAt: Date | null;
  lastDiscoveredAt: Date;
  manifest: boolean;
}
export interface AuditDirectoryEntry { id: string; employer: string; approvable: boolean }

export type PrimaryCategory =
  | "already_registered"
  | "confirmed_duplicate"
  | "invalid_url"
  | "probable_duplicate"
  | "cross_provider_overlap"
  | "verified_awaiting_registration"
  | "ownership_pending"
  | "manifest_access_review"
  | "unsupported_source"
  | "awaiting_validation"
  | "stale_unvalidated"
  | "directory_approvable"
  | "directory_link_only";

export const PRIMARY_LABELS: Record<PrimaryCategory, string> = {
  already_registered: "Already registered (same source as a registered board)",
  confirmed_duplicate: "Confirmed duplicate of another queued candidate",
  invalid_url: "Invalid or non-public URL",
  probable_duplicate: "Probable duplicate (another careers page on the same site)",
  cross_provider_overlap: "Same employer queued through another provider",
  verified_awaiting_registration: "Ownership verified, awaiting registration",
  ownership_pending: "Board live, ownership not proven (manual review)",
  manifest_access_review: "Career manifest: needs employer link + polling permission review",
  unsupported_source: "Unsupported: no approved extraction/polling route",
  awaiting_validation: "Discovered, not yet validated",
  stale_unvalidated: "Discovered, not validated, not seen for 30+ days",
  directory_approvable: "Directory entry, approvable (ATS board recognized)",
  directory_link_only: "Directory entry, link only (no supported adapter)",
};

const STALE_MS = 30 * 86_400_000;

export interface AuditResult {
  total: number;
  candidates: number;
  directory: number;
  primary: Record<PrimaryCategory, number>;
  byStatus: Record<string, number>;
  byProvider: Record<string, number>;
  uniqueEmployers: number;
  uniqueSourceIdentities: number;
  /** Secondary overlap flags (may overlap primary categories). */
  overlapFlags: Record<OverlapKind, number>;
  groups: { kind: OverlapKind; members: string[] }[];
  rows: { id: string; label: string; category: PrimaryCategory }[];
  boards: { total: number; duplicates: { kind: OverlapKind; a: string; b: string }[] };
}

const label = (c: AuditCandidate) => `${c.companyName ?? c.boardToken} [${c.provider}] ${c.boardUrl}`;
const empty = <K extends string>(keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>;

export function auditQueue(boards: readonly AuditBoard[], open: readonly AuditCandidate[], directory: readonly AuditDirectoryEntry[], now = new Date()): AuditResult {
  const primary = empty(Object.keys(PRIMARY_LABELS) as PrimaryCategory[]);
  const overlapFlags = empty<OverlapKind>(["confirmed_duplicate", "probable_duplicate", "cross_provider_overlap", "same_employer_distinct_board"]);
  const rows: AuditResult["rows"] = [];
  const groups: AuditResult["groups"] = [];
  const seenPairs = new Set<string>();
  const byStatus: Record<string, number> = {};
  const byProvider: Record<string, number> = {};
  const withNames = open.map((c) => ({ ...c, employerName: c.companyName }));
  // Within-queue duplicates: the first member of a pair (stable: oldest id order) stays primary; later ones are classified as duplicates.
  const ordered = [...withNames].sort((a, b) => a.id.localeCompare(b.id));
  const rank = new Map(ordered.map((c, i) => [c.id, i]));

  for (const c of withNames) {
    byStatus[c.status] = (byStatus[c.status] ?? 0) + 1;
    byProvider[c.provider] = (byProvider[c.provider] ?? 0) + 1;
    const vsBoards = findOverlaps(c, boards);
    const vsQueue = findOverlaps(c, withNames, (o) => o.id === c.id);
    for (const o of vsQueue) {
      const key = [c.id, o.other.id].sort().join("|") + o.kind;
      if (!seenPairs.has(key)) {
        seenPairs.add(key);
        overlapFlags[o.kind]++;
        groups.push({ kind: o.kind, members: [label(c), label(o.other)] });
      }
    }
    for (const o of vsBoards) {
      overlapFlags[o.kind]++;
      groups.push({ kind: o.kind, members: [label(c), `REGISTERED ${o.other.employerName} [${o.other.provider}] ${o.other.boardUrl}`] });
    }
    const later = (kind: OverlapKind) => vsQueue.some((o) => o.kind === kind && (rank.get(o.other.id) ?? 0) < (rank.get(c.id) ?? 0));
    // A careers page whose employer is also queued on an ATS board is the redundant member.
    const crossRedundant = c.provider === "company_site" && vsQueue.some((o) => o.kind === "cross_provider_overlap" && o.other.provider !== "company_site");

    let category: PrimaryCategory;
    if (vsBoards.some((o) => o.kind === "confirmed_duplicate")) category = "already_registered";
    else if (later("confirmed_duplicate")) category = "confirmed_duplicate";
    else if (!checkSiteUrl(c.boardUrl).ok) category = "invalid_url";
    else if (later("probable_duplicate")) category = "probable_duplicate";
    else if (crossRedundant || vsBoards.some((o) => o.kind === "cross_provider_overlap" || o.kind === "probable_duplicate")) category = "cross_provider_overlap";
    else if (c.status === "verified") category = "verified_awaiting_registration";
    else if (c.status === "unsupported") category = "unsupported_source";
    else if (c.status === "pending_review" && c.manifest) category = "manifest_access_review";
    else if (c.status === "pending_review") category = "ownership_pending";
    else if (now.getTime() - c.lastDiscoveredAt.getTime() > STALE_MS) category = "stale_unvalidated";
    else category = "awaiting_validation";
    primary[category]++;
    rows.push({ id: c.id, label: label(c), category });
  }
  for (const d of directory) {
    const category: PrimaryCategory = d.approvable ? "directory_approvable" : "directory_link_only";
    primary[category]++;
    rows.push({ id: d.id, label: `${d.employer} [directory]`, category });
  }

  const employerKeys = new Set([
    ...open.map((c) => (c.companyName ?? c.boardToken).toLowerCase().replace(/[^a-z0-9]/g, "")),
    ...directory.map((d) => d.employer.toLowerCase().replace(/[^a-z0-9]/g, "")),
  ]);
  const boardDupes: AuditResult["boards"]["duplicates"] = [];
  for (let i = 0; i < boards.length; i++) {
    for (const o of findOverlaps(boards[i], boards.slice(i + 1))) {
      if (o.kind !== "same_employer_distinct_board") boardDupes.push({ kind: o.kind, a: `${boards[i].employerName} ${boards[i].boardUrl}`, b: `${o.other.employerName} ${o.other.boardUrl}` });
    }
  }
  return {
    total: open.length + directory.length,
    candidates: open.length,
    directory: directory.length,
    primary,
    byStatus,
    byProvider,
    uniqueEmployers: employerKeys.size,
    uniqueSourceIdentities: new Set(open.map((c) => `${c.provider}|${c.boardToken}|${c.region ?? ""}`)).size + directory.length,
    overlapFlags,
    groups,
    rows,
    boards: { total: boards.length, duplicates: boardDupes },
  };
}
