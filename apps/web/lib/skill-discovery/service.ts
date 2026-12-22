/**
 * Skill discovery run: enumerate every repository the owner can reach or contributed to, scan the ones that changed
 * within a GitHub call budget, and rebuild the Master Skills inventory only when its inputs changed.
 *
 * Coverage sources: /user/repos (owner, collaborator, organization member) plus repositories where the owner authored
 * pull requests (search), so contributions to other people's repositories are not missed.
 *
 * Budget and resumability: a run stops cleanly at `maxCalls` or on a GitHub rate limit; repositories not reached keep
 * their previous scan and are picked up by the next run (changed repositories first, newest push first). No AI calls.
 */
import { createHash } from "node:crypto";
import { GithubError, type RepoInfo } from "../github/client";
import type { Identity } from "../github/identity";
import type { Evidence } from "../studio/master";
import { buildInventory, INVENTORY_VERSION, type SkillInventory } from "./inventory";
import { SCAN_VERSION, scanRepository, type RepoScan, type ScanLimits, type SkillScanReader } from "./scan";
import type { ScanStore } from "./store";

export interface DiscoveryReader extends SkillScanReader {
  login(): Promise<string>;
  listRepos(page?: number): Promise<RepoInfo[]>;
  getRepo(owner: string, name: string): Promise<RepoInfo>;
  searchPullRequestRepos(login: string, page?: number): Promise<{ total: number; repos: { owner: string; name: string }[] }>;
}
export interface DiscoveryDeps {
  gh: DiscoveryReader; store: ScanStore; identities: readonly Identity[]; evidence: Evidence;
  /** "owner/name" → linked experience (from `repositories.experience_id`). */
  links?: Record<string, { id: string; title: string }>;
  now: () => Date; log?: (event: string, data: Record<string, unknown>) => void;
  maxCalls?: number; limits?: Partial<ScanLimits>; maxPullSearchPages?: number;
}
export interface DiscoveryResult {
  calls: number; repos: number; scanned: number; reused: number; deferred: number; failed: { repo: string; error: string }[];
  stoppedBy: "done" | "budget" | "rate_limit"; inventoryRebuilt: boolean; inventory: SkillInventory | null;
}

export const DEFAULT_MAX_CALLS = 3000;

export async function runSkillDiscovery(d: DiscoveryDeps): Promise<DiscoveryResult> {
  const maxCalls = d.maxCalls ?? DEFAULT_MAX_CALLS;
  const log = d.log ?? (() => {});
  let calls = 0;
  const call = async <T>(f: () => Promise<T>) => { calls++; return f(); };
  const result: DiscoveryResult = { calls: 0, repos: 0, scanned: 0, reused: 0, deferred: 0, failed: [], stoppedBy: "done", inventoryRebuilt: false, inventory: null };

  // ---- enumerate ----
  const login = await call(() => d.gh.login());
  const repos = new Map<number, { info: RepoInfo; via: RepoScan["via"] }>();
  for (let page = 1; page <= 20; page++) {
    const list = await call(() => d.gh.listRepos(page));
    for (const r of list) repos.set(r.id, { info: r, via: "listing" });
    if (list.length < 100) break;
  }
  const listed = new Set([...repos.values()].map((r) => `${r.info.owner}/${r.info.name}`.toLowerCase()));
  try {
    for (let page = 1; page <= (d.maxPullSearchPages ?? 3); page++) {
      const found = await call(() => d.gh.searchPullRequestRepos(login, page));
      for (const r of found.repos) {
        const k = `${r.owner}/${r.name}`.toLowerCase(); if (listed.has(k)) continue; listed.add(k);
        try { const info = await call(() => d.gh.getRepo(r.owner, r.name)); if (!repos.has(info.id)) repos.set(info.id, { info, via: "pull_requests" }); }
        catch (e) { if (!(e instanceof GithubError) || e.health === "rate_limited") throw e; } // deleted or private: skip
      }
      if (found.repos.length < 100) break;
    }
  } catch (e) { if (e instanceof GithubError && e.health === "rate_limited") { result.stoppedBy = "rate_limit"; } else throw e; }
  result.repos = repos.size;

  // ---- scan changed repositories, newest push first ----
  const meta = new Map((await d.store.meta()).map((m) => [m.githubRepoId, m]));
  const unchanged = (r: RepoInfo) => { const m = meta.get(r.id); return !!m && m.scanVersion === SCAN_VERSION && m.status !== "failed" && !!r.pushedAt && m.pushedAt === r.pushedAt; };
  const todo = [...repos.values()].filter((r) => !unchanged(r.info))
    .sort((a, b) => Number(!meta.has(b.info.id)) - Number(!meta.has(a.info.id)) || String(b.info.pushedAt ?? "").localeCompare(String(a.info.pushedAt ?? "")));
  result.reused = repos.size - todo.length;
  const perRepoCeiling = 60; // worst case of one scan with default limits, so a scan never starts without room to finish
  for (const { info, via } of todo) {
    if (result.stoppedBy === "rate_limit") { result.deferred++; continue; }
    if (calls + perRepoCeiling > maxCalls) { result.stoppedBy = "budget"; result.deferred++; continue; }
    const prev = (await d.store.load([info.id])).get(info.id) ?? null;
    try {
      const scan = await scanRepository(d.gh, info, { identities: d.identities, login, now: d.now, limits: d.limits, via }, prev);
      calls += scan.calls;
      await d.store.save(scan);
      result.scanned++;
      log("skill_scan", { repo: `${info.owner}/${info.name}`, status: scan.status, calls: scan.calls });
    } catch (e) {
      if (e instanceof GithubError && e.health === "rate_limited") { result.stoppedBy = "rate_limit"; result.deferred++; continue; }
      const error = e instanceof Error ? e.message.slice(0, 160) : "error";
      result.failed.push({ repo: `${info.owner}/${info.name}`, error });
      // Keep a previous good scan; record a failure only for a repository never scanned.
      if (!prev) await d.store.save({ version: SCAN_VERSION, repo: { id: info.id, owner: info.owner, name: info.name, visibility: info.visibility, isFork: info.isFork, isArchived: info.isArchived, defaultBranch: info.defaultBranch }, via, pushedAt: null, headSha: null, treeSha: null, scannedAt: d.now().toISOString(), status: "failed", limitations: [error], languages: {}, pathSignals: [], files: [], attribution: {}, involvement: { ownCommits: 0, sampledCommits: 0, historyComplete: false, firstOwn: null, lastOwn: null, ownPulls: 0, mergedOwnPulls: 0, reviews: 0, reviewsSampled: 0 }, calls: 0 });
    }
  }
  result.calls = calls;

  // ---- rebuild the inventory only when its inputs changed ----
  const current = [...repos.keys()];
  const metaNow = new Map((await d.store.meta()).map((m) => [m.githubRepoId, m]));
  const inputHash = createHash("sha256").update(JSON.stringify({
    v: SCAN_VERSION, iv: INVENTORY_VERSION, evidence: d.evidence.hash, links: d.links ?? {}, ids: d.identities.filter((i) => i.status === "confirmed").map((i) => `${i.kind}:${i.value}`).sort(),
    scans: current.sort((a, b) => a - b).map((id) => [id, metaNow.get(id)?.headSha ?? null, metaNow.get(id)?.status ?? null]),
  })).digest("hex");
  const stored = await d.store.loadInventory();
  if (stored && stored.inputHash === inputHash) { result.inventory = stored.inventory; return result; }
  const scans = [...(await d.store.load(current)).values()];
  const inventory = buildInventory(scans, d.evidence, { links: d.links, now: d.now });
  await d.store.saveInventory(inventory, inputHash);
  result.inventory = inventory; result.inventoryRebuilt = true;
  return result;
}
