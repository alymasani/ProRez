import report from "@/docs/canadian-career-source-report-2026-11-23.json";
import type { EmployerBoard } from "../types";
import { canonicalCareerUrl, recognizeAtsUrl, type RecognizedAtsUrl } from "../boards/board-url";
import { isThirdPartyDomain } from "./links";
import { checkSiteUrl } from "./net";

export const canadianCareerSources = report.sources;
export type CareerDirectoryEntry = (typeof canadianCareerSources)[number];

/** Directory data is a hint. Only supported public URLs may enter the registry. */
export function directoryBoard(source: CareerDirectoryEntry): RecognizedAtsUrl | null {
  if (source.disposition === "policy_restricted") return null;
  const checked = checkSiteUrl(source.url);
  if (!checked.ok) return null;
  const ats = recognizeAtsUrl(checked.url.href);
  if (ats) return ats;
  if (source.provider !== "unknown" || !source.canonicalUrl || isThirdPartyDomain(checked.url.hostname)) return null;
  const generic = canonicalCareerUrl(checked.url.href);
  if (!generic || generic.url !== source.canonicalUrl) return null;
  return { provider: "company_site", boardToken: generic.token, canonicalBoardUrl: generic.url, region: null, kind: "board", postingId: null };
}

export type DirectoryStatus = "Sync scheduled" | "Sync paused" | "Registered" | "Needs review" | "Link only";

export interface DirectorySource {
  id: string;
  employer: string;
  url: string;
  host: string;
  provider: string | null;
  geography: string;
  status: DirectoryStatus;
  activeJobs: number | null;
}

function boardKey({ provider, boardToken, region }: Pick<EmployerBoard, "provider" | "boardToken" | "region">) {
  return JSON.stringify([provider, boardToken, region ?? null]);
}

function urlKey(raw: string): string {
  const safe = checkSiteUrl(raw);
  if (!safe.ok) return raw;
  safe.url.hash = "";
  return safe.url.href.replace(/\/$/, "");
}

/** Combine published research links with the current registry status. */
export function loadSourceDirectory(boards: readonly EmployerBoard[]): DirectorySource[] {
  const realBoards = boards.filter((board) => !board.isDemo);
  const byUrl = new Map(realBoards.map((board) => [urlKey(board.boardUrl), board]));
  const byIdentity = new Map(realBoards.map((board) => [boardKey(board), board]));
  return [...canadianCareerSources].sort((a, b) => b.priority - a.priority || a.employer.localeCompare(b.employer)).flatMap((source) => {
    const checked = checkSiteUrl(source.url);
    if (!checked.ok) return [];
    const recognized = directoryBoard(source);
    const board = byUrl.get(urlKey(source.canonicalUrl ?? source.url)) ??
      (recognized ? byIdentity.get(boardKey(recognized)) : undefined);
    let status: DirectoryStatus = recognized ? "Needs review" : "Link only";
    if (board) {
      status = board.nextSyncAt || board.syncing ? "Sync scheduled" :
        !board.enabled || board.lastErrorCode ? "Sync paused" : "Registered";
    }
    return [{
      id: source.id,
      employer: source.employer,
      url: checked.url.href,
      host: checked.url.hostname,
      provider: source.provider === "unknown" ? null : source.provider,
      geography: source.geography,
      status,
      activeJobs: board?.activeJobCount ?? null,
    }];
  });
}
