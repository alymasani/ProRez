/**
 * Bounded collection of attribution evidence from GitHub (M16G). Read-only GETs through the existing client; history is pinned to the
 * analysed commit (the `sha` parameter accepts a commit), so later pushes cannot change the answer. Emails are matched in memory
 * against the owner's confirmed identities and are never stored.
 */
import type { CommitInfo } from "../github/client";
import type { Identity } from "../github/identity";
import type { AttributionInput, PullFact } from "./ownership";

export interface AttributionReader {
  listCommits(owner: string, name: string, opts: { branch?: string; path?: string; perPage?: number }): Promise<CommitInfo[]>;
  listPulls(owner: string, name: string, opts?: { perPage?: number }): Promise<{ number: number; authorLogin: string | null; merged: boolean; title: string }[]>;
  listReviewers(owner: string, name: string, pull: number): Promise<string[]>;
}
export interface CollectLimits { maxPaths: number; maxPulls: number; maxRequests: number }
export const DEFAULT_COLLECT_LIMITS: CollectLimits = { maxPaths: 8, maxPulls: 20, maxRequests: 40 };

export async function collectAttributionEvidence(reader: AttributionReader, repo: { owner: string; name: string }, commit: string, paths: readonly string[], identities: readonly Identity[], limits: CollectLimits = DEFAULT_COLLECT_LIMITS): Promise<AttributionInput & { requests: number; truncated: boolean }> {
  let requests = 0; let truncated = false;
  const commitsByPath: Record<string, CommitInfo[]> = {};
  const chosen = [...new Set(paths)].slice(0, limits.maxPaths);
  if (paths.length > chosen.length) truncated = true;
  for (const p of chosen) {
    if (requests >= limits.maxRequests) { truncated = true; break; }
    requests++;
    commitsByPath[p] = await reader.listCommits(repo.owner, repo.name, { branch: commit, path: p, perPage: 50 });
  }
  const pulls: PullFact[] = [];
  if (identities.some((i) => i.status === "confirmed" && i.kind === "github") && requests < limits.maxRequests) {
    requests++;
    const list = (await reader.listPulls(repo.owner, repo.name, { perPage: limits.maxPulls })).slice(0, limits.maxPulls);
    for (const pr of list) {
      if (requests >= limits.maxRequests) { truncated = true; pulls.push({ number: pr.number, authorLogin: pr.authorLogin, merged: pr.merged, reviewers: [] }); continue; }
      requests++;
      pulls.push({ number: pr.number, authorLogin: pr.authorLogin, merged: pr.merged, reviewers: await reader.listReviewers(repo.owner, repo.name, pr.number) });
    }
  }
  return { identities, commitsByPath, pulls, requests, truncated };
}
