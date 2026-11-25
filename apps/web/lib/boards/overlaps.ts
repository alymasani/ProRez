/**
 * Centralized career-source overlap checker.
 *
 * Exact duplicates (same provider + canonical token, or the same canonical
 * board URL) are already impossible at the database level: employer_boards and
 * discovery_candidates are UNIQUE on (provider, board_token) and boards on
 * board_url, and registration links an existing board instead of creating a
 * second one (lib/discovery/register.ts). This module classifies the overlaps
 * those keys cannot see, so the review queue, candidate approval and manual
 * registration all use one definition:
 *
 * - confirmed_duplicate: same provider identity (token + region), or the same
 *   normalized URL (scheme, www., case of host, trailing slash, query and
 *   fragment ignored).
 * - probable_duplicate: two company career pages on the same host, where one
 *   listing usually contains the other ("All jobs" vs "Students").
 * - same_employer_distinct_board: same Workday tenant + host but a different
 *   career site, or the same token in a different Lever region. Never merged.
 * - cross_provider_overlap: different providers whose employer names match
 *   after normalization (e.g. an Ashby board and a careers page). Review only.
 *
 * Similar names alone never make a duplicate; only confirmed duplicates are
 * eligible for automatic handling, and even those are linked, never deleted.
 */
import type { AtsProvider } from "../types";
import { workdayEndpoints } from "./board-url";

export type OverlapKind = "confirmed_duplicate" | "probable_duplicate" | "same_employer_distinct_board" | "cross_provider_overlap";

export interface SourceIdentity {
  provider: AtsProvider | string;
  boardToken: string;
  region?: string | null;
  boardUrl: string;
  employerName?: string | null;
}

export const OVERLAP_LABELS: Record<OverlapKind, string> = {
  confirmed_duplicate: "Duplicate",
  probable_duplicate: "Probable duplicate",
  same_employer_distinct_board: "Same employer, distinct board",
  cross_provider_overlap: "Also listed via another provider",
};

/** Host (lowercase, no www.) + path (no trailing slash). Query, fragment and scheme are ignored. */
export function normalizeSourceUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const path = u.pathname.replace(/\/+$/, "");
    return `${u.hostname.toLowerCase().replace(/^www\./, "")}${path}`;
  } catch {
    return null;
  }
}

const LEGAL_SUFFIXES = /\b(incorporated|inc|ltd|limited|llc|llp|corp|corporation|company|co|plc|gmbh|sa|ag|group|holdings|technologies|technology|canada)\b/g;

/** Comparable employer name; empty when too short to be meaningful. */
export function normalizeEmployerName(name: string | null | undefined): string {
  const n = (name ?? "").toLowerCase().replace(/&/g, "and").replace(LEGAL_SUFFIXES, "").replace(/[^a-z0-9]/g, "");
  return n.length >= 3 ? n : "";
}

function host(url: string): string | null {
  const n = normalizeSourceUrl(url);
  return n ? n.split("/")[0] : null;
}

/** Classifies the relationship between two sources, or null when unrelated. */
export function classifyOverlap(a: SourceIdentity, b: SourceIdentity): OverlapKind | null {
  const token = (s: SourceIdentity) => s.boardToken.toLowerCase();
  if (a.provider === b.provider && token(a) === token(b)) {
    return (a.region ?? null) === (b.region ?? null) ? "confirmed_duplicate" : "same_employer_distinct_board";
  }
  const ua = normalizeSourceUrl(a.boardUrl);
  if (ua && ua === normalizeSourceUrl(b.boardUrl)) return "confirmed_duplicate";

  if (a.provider === "workday" && b.provider === "workday") {
    const wa = workdayEndpoints(token(a));
    const wb = workdayEndpoints(token(b));
    if (wa && wb && wa.host === wb.host && wa.tenant === wb.tenant) return "same_employer_distinct_board";
  }
  if (a.provider === "company_site" && b.provider === "company_site") {
    const ha = host(a.boardUrl);
    if (ha && ha === host(b.boardUrl)) return "probable_duplicate";
  }
  if (a.provider !== b.provider) {
    const na = normalizeEmployerName(a.employerName);
    if (na && na === normalizeEmployerName(b.employerName)) return "cross_provider_overlap";
  }
  return null;
}

export interface Overlap<T> {
  kind: OverlapKind;
  other: T;
}

const SEVERITY: Record<OverlapKind, number> = {
  confirmed_duplicate: 0,
  probable_duplicate: 1,
  cross_provider_overlap: 2,
  same_employer_distinct_board: 3,
};

/** Every overlap of `source` within `others` (itself excluded by `isSelf`), most severe first. */
export function findOverlaps<T extends SourceIdentity>(source: SourceIdentity, others: readonly T[], isSelf: (o: T) => boolean = () => false): Overlap<T>[] {
  const out: Overlap<T>[] = [];
  for (const other of others) {
    if (isSelf(other)) continue;
    const kind = classifyOverlap(source, other);
    if (kind) out.push({ kind, other });
  }
  return out.sort((x, y) => SEVERITY[x.kind] - SEVERITY[y.kind]);
}

type OverlapDb = {
  employerBoard: { findMany(args: { select: { id: true; provider: true; boardToken: true; region: true; boardUrl: true; employerName: true } }): Promise<{ id: string; provider: string; boardToken: string; region: string | null; boardUrl: string; employerName: string }[]> };
};

export interface RegisteredBoardRef extends SourceIdentity {
  id: string;
  employerName: string;
}

/** Overlaps of `source` with registered boards (the registry is small: one indexed scan). */
export async function registeredOverlaps(db: OverlapDb, source: SourceIdentity, excludeBoardId?: string): Promise<Overlap<RegisteredBoardRef>[]> {
  const boards = await db.employerBoard.findMany({ select: { id: true, provider: true, boardToken: true, region: true, boardUrl: true, employerName: true } });
  return findOverlaps(source, boards, (b) => b.id === excludeBoardId);
}

/** One-line description of the most relevant overlap, for notices and previews. */
export function describeOverlap(o: Overlap<RegisteredBoardRef>): string {
  const name = `${o.other.employerName} (${o.other.boardUrl})`;
  switch (o.kind) {
    case "confirmed_duplicate":
      return `This is the same source as the registered board ${name}.`;
    case "probable_duplicate":
      return `A registered careers page on the same site, ${name}, probably lists the same jobs.`;
    case "cross_provider_overlap":
      return `${o.other.employerName} is already registered through another source: ${o.other.boardUrl}. Jobs seen on both are recorded once.`;
    case "same_employer_distinct_board":
      return `Same employer as ${name}, but a distinct board; both can be registered.`;
  }
}
