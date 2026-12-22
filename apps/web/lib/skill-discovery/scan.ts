/**
 * Per-repository skill scan (Stage 2 GitHub discovery). Read-only GitHub GETs, deterministic extraction, no model calls.
 *
 * Unlike the M16E index (lib/repo-index, deep and only for linked repositories), this scan is light enough to cover EVERY
 * repository the owner owns or took part in: one branch read, one tree read, a bounded number of manifest/CI/infra blobs,
 * a sample of the commit history and per-area commit attribution.
 *
 * Incremental: a repository whose `pushed_at` and scan version are unchanged costs zero calls; one whose default-branch
 * head is unchanged costs one; otherwise unchanged blobs (same sha) reuse their previous signals, and only commits since the
 * previous scan are read.
 *
 * Discovery is never restricted by authorship. Authorship only feeds `attribution`, which says who committed each area.
 */
import { GithubError, type CommitInfo, type RepoInfo } from "../github/client";
import { isOwnCommit, type Identity } from "../github/identity";
import { analyzeFile } from "../repo-index/extract";
import { languageOf } from "../repo-index/classify";
import { fileSignals, notebookCode, summarizeTree, type Signal } from "./signals";
import { classify } from "../repo-index/classify";

/** 3: protocol and driver path rules (BLE, SPI, I2C, UART, CAN source files). A bump re-reads every repository once. */
export const SCAN_VERSION = 3;

export interface SkillScanReader {
  getBranch(o: string, n: string, branch: string): Promise<{ sha: string; treeSha: string }>;
  getTree(o: string, n: string, treeSha: string): Promise<{ truncated: boolean; entries: { path: string; blobSha: string; size: number }[] }>;
  getBlob(o: string, n: string, sha: string): Promise<string | null>;
  listCommits(o: string, n: string, opts?: { branch?: string; page?: number; path?: string; perPage?: number; since?: string }): Promise<CommitInfo[]>;
  listPulls(o: string, n: string, opts?: { page?: number; perPage?: number }): Promise<{ number: number; authorLogin: string | null; merged: boolean; title: string }[]>;
  listReviewers(o: string, n: string, pull: number): Promise<string[]>;
}

export interface ScanLimits { maxBlobs: number; maxBlobBytes: number; maxCommitPages: number; maxPathQueries: number; maxReviewPulls: number; maxProbeFiles: number; maxNotebookBytes: number }
export const DEFAULT_SCAN_LIMITS: ScanLimits = { maxBlobs: 24, maxBlobBytes: 200_000, maxCommitPages: 3, maxPathQueries: 8, maxReviewPulls: 8, maxProbeFiles: 4, maxNotebookBytes: 2_000_000 };

export interface ScannedFile { path: string; blobSha: string; signals: Signal[] }
/** Who committed one area (a directory or file that carries signals). `checked: false` = not queried (budget). */
export interface AreaAttribution { own: boolean; others: boolean; lastOwn: string | null; checked: boolean }
export interface Involvement {
  ownCommits: number; sampledCommits: number; historyComplete: boolean; firstOwn: string | null; lastOwn: string | null;
  ownPulls: number; mergedOwnPulls: number; reviews: number; reviewsSampled: number;
}
export interface RepoScan {
  version: number;
  repo: { id: number; owner: string; name: string; visibility: string; isFork: boolean; isArchived: boolean; defaultBranch: string | null };
  /** How the repository was found: owned/collaborator listing, or pull requests the owner authored elsewhere. */
  via: "listing" | "pull_requests";
  pushedAt: string | null; headSha: string | null; treeSha: string | null; scannedAt: string;
  status: "complete" | "partial" | "empty" | "failed";
  limitations: string[];
  languages: Record<string, number>;
  /** Path-only signals (presence rules and languages). */
  pathSignals: Signal[];
  /** Evidence files whose content was read (manifests, CI, infrastructure, root README). */
  files: ScannedFile[];
  /** area (directory or file) → attribution. */
  attribution: Record<string, AreaAttribution>;
  involvement: Involvement;
  /** GitHub calls this scan made (0 when reused). */
  calls: number;
}

export interface ScanContext { identities: readonly Identity[]; login: string | null; now: () => Date; limits?: Partial<ScanLimits>; via?: RepoScan["via"] }

const emptyInvolvement = (): Involvement => ({ ownCommits: 0, sampledCommits: 0, historyComplete: false, firstOwn: null, lastOwn: null, ownPulls: 0, mergedOwnPulls: 0, reviews: 0, reviewsSampled: 0 });
const minIso = (a: string | null, b: string | null) => (!a ? b : !b ? a : a < b ? a : b);
const maxIso = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);

/** The area a signal belongs to for attribution: infra/CI directories as a whole, other files individually. */
export function areaOf(s: Pick<Signal, "path" | "source">): string | null {
  if (!s.path) return null;
  const parts = s.path.split("/");
  if (s.source === "language") return s.path; // already a source directory
  if (parts[0] === ".github" && parts[1] === "workflows") return ".github/workflows";
  if ((s.source === "infra" || s.source === "ci" || s.source === "firmware") && parts.length > 1) return parts.slice(0, parts.length > 2 ? 2 : 1).join("/");
  return s.path;
}

export async function scanRepository(gh: SkillScanReader, repo: RepoInfo, ctx: ScanContext, prev?: RepoScan | null): Promise<RepoScan> {
  const L = { ...DEFAULT_SCAN_LIMITS, ...ctx.limits };
  const now = ctx.now().toISOString();
  const meta = { id: repo.id, owner: repo.owner, name: repo.name, visibility: repo.visibility, isFork: repo.isFork, isArchived: repo.isArchived, defaultBranch: repo.defaultBranch };
  const via = ctx.via ?? prev?.via ?? "listing";
  const reusable = prev && prev.version === SCAN_VERSION && prev.status !== "failed";
  if (reusable && repo.pushedAt && prev.pushedAt === repo.pushedAt) return { ...prev, repo: meta, via, calls: 0 };

  let calls = 0;
  const call = async <T>(f: () => Promise<T>): Promise<T> => { calls++; return f(); };
  const own = (c: CommitInfo) => isOwnCommit(ctx.identities, c) || (!!ctx.login && !!c.authorLogin && c.authorLogin.toLowerCase() === ctx.login.toLowerCase());
  const limitations: string[] = [];
  const base: RepoScan = { version: SCAN_VERSION, repo: meta, via, pushedAt: repo.pushedAt ?? null, headSha: null, treeSha: null, scannedAt: now, status: "complete", limitations, languages: {}, pathSignals: [], files: [], attribution: {}, involvement: emptyInvolvement(), calls: 0 };

  if (!repo.defaultBranch) return { ...base, status: "empty", limitations: ["No default branch (empty repository)."] };
  let head: { sha: string; treeSha: string };
  try { head = await call(() => gh.getBranch(repo.owner, repo.name, repo.defaultBranch!)); }
  catch (e) {
    if (e instanceof GithubError && (e.status === 409 || e.health === "not_found")) return { ...base, status: "empty", limitations: ["The default branch has no commits."], calls };
    throw e;
  }
  if (reusable && prev.headSha === head.sha) return { ...prev, repo: meta, via, pushedAt: repo.pushedAt ?? prev.pushedAt, calls };

  // ---- tree and path-only signals ----
  const tree = await call(() => gh.getTree(repo.owner, repo.name, head.treeSha));
  if (tree.truncated) limitations.push("GitHub truncated the file tree; some paths were not seen.");
  const summary = summarizeTree(tree.entries);

  // ---- evidence files (reuse unchanged blobs) ----
  const prevFiles = new Map((reusable ? prev.files : []).map((f) => [f.blobSha, f]));
  const files: ScannedFile[] = []; let fetched = 0; let skipped = 0;
  for (const f of summary.evidence) {
    const old = prevFiles.get(f.blobSha);
    if (old) { files.push({ ...old, path: f.path }); continue; }
    if (f.size > L.maxBlobBytes) { skipped++; continue; }
    if (fetched >= L.maxBlobs) { skipped++; continue; }
    fetched++;
    const text = await call(() => gh.getBlob(repo.owner, repo.name, f.blobSha));
    if (text == null) continue;
    const analysis = analyzeFile(f.path, f.blobSha, text, languageOf(f.path), { maxObservations: 200 });
    files.push({ path: f.path, blobSha: f.blobSha, signals: fileSignals(f.path, f.category, analysis) });
  }
  // Import probes: the largest Python files and notebooks, read for their imports (ML and scripting repositories often have
  // no manifest). Bounded by maxProbeFiles; unchanged blobs are reused like evidence files.
  const probes = tree.entries
    .filter((f) => /\.(py|ipynb)$/i.test(f.path) && ["source", "other"].includes(classify(f.path)) && f.size <= (f.path.endsWith(".ipynb") ? L.maxNotebookBytes : L.maxBlobBytes))
    .sort((a, b) => b.size - a.size).slice(0, L.maxProbeFiles);
  for (const f of probes) {
    const old = prevFiles.get(f.blobSha);
    if (old) { files.push({ ...old, path: f.path }); continue; }
    const raw = await call(() => gh.getBlob(repo.owner, repo.name, f.blobSha));
    if (raw == null) continue;
    const code = f.path.endsWith(".ipynb") ? notebookCode(raw) : raw;
    const analysis = analyzeFile(f.path.replace(/\.ipynb$/i, ".py"), f.blobSha, code, "python", { maxObservations: 200 });
    files.push({ path: f.path, blobSha: f.blobSha, signals: fileSignals(f.path, "source", analysis).map((s) => ({ ...s, path: f.path })) });
  }
  if (skipped) limitations.push(`${skipped} evidence file(s) not read (size or per-repository budget).`);

  // ---- commit history sample (incremental: only commits since the previous head) ----
  const inv: Involvement = reusable && prev.headSha ? { ...prev.involvement } : emptyInvolvement();
  const since = reusable && prev.headSha ? prev.scannedAt : undefined;
  let complete = false; let newCommits = 0;
  for (let page = 1; page <= L.maxCommitPages; page++) {
    const commits = await call(() => gh.listCommits(repo.owner, repo.name, { branch: repo.defaultBranch!, page, perPage: 100, ...(since ? { since } : {}) }));
    for (const c of commits) {
      newCommits++; inv.sampledCommits++;
      if (own(c)) { inv.ownCommits++; inv.firstOwn = minIso(inv.firstOwn, c.date); inv.lastOwn = maxIso(inv.lastOwn, c.date); }
    }
    if (commits.length < 100) { complete = true; break; }
  }
  inv.historyComplete = since ? prev!.involvement.historyComplete && complete : complete;
  if (!complete) limitations.push(`Commit history sampled (${inv.sampledCommits} most recent commits${since ? " since the previous scan" : ""}).`);

  // ---- pull requests and reviews (owner-authored PRs; reviews on others' PRs) ----
  if (ctx.login) {
    const pulls = await call(() => gh.listPulls(repo.owner, repo.name, { perPage: 100 }));
    const mine = pulls.filter((p) => p.authorLogin?.toLowerCase() === ctx.login!.toLowerCase());
    inv.ownPulls = mine.length; inv.mergedOwnPulls = mine.filter((p) => p.merged).length;
    const others = pulls.filter((p) => p.authorLogin && p.authorLogin.toLowerCase() !== ctx.login!.toLowerCase()).slice(0, L.maxReviewPulls);
    let reviews = 0;
    for (const p of others) { const r = await call(() => gh.listReviewers(repo.owner, repo.name, p.number)); if (r.some((x) => x.toLowerCase() === ctx.login!.toLowerCase())) reviews++; }
    inv.reviews = reviews; inv.reviewsSampled = others.length;
  }

  // ---- per-area attribution (directories/files carrying signals) ----
  const allSignals = [...summary.signals, ...files.flatMap((f) => f.signals)];
  const weight = (s: Signal) => (s.source === "infra" || s.source === "ci" ? 0 : s.source === "firmware" ? 1 : s.source === "language" ? 2 : s.source === "test" ? 3 : s.source === "dependency" ? 4 : 5);
  const areas = [...new Map(allSignals.filter((s) => areaOf(s)).sort((a, b) => weight(a) - weight(b)).map((s) => [areaOf(s)!, s])).keys()];
  const attribution: Record<string, AreaAttribution> = {};
  const prevAttr = reusable ? prev.attribution : {};
  const changedPaths = new Set(files.filter((f) => !prevFiles.has(f.blobSha)).map((f) => f.path));
  let queries = 0;
  for (const area of areas) {
    const old = prevAttr[area];
    const touched = [...changedPaths].some((p) => p === area || p.startsWith(`${area}/`));
    if (old?.checked && !touched && newCommits === 0) { attribution[area] = old; continue; }
    if (inv.ownCommits === 0 && inv.historyComplete) { attribution[area] = { own: false, others: true, lastOwn: null, checked: true }; continue; } // no own commit anywhere
    if (queries >= L.maxPathQueries) { attribution[area] = old ?? { own: false, others: false, lastOwn: null, checked: false }; continue; }
    queries++;
    const path = area === "." ? undefined : area;
    const commits = await call(() => gh.listCommits(repo.owner, repo.name, { branch: repo.defaultBranch!, perPage: 100, ...(path ? { path } : {}) }));
    const mine = commits.filter(own);
    attribution[area] = { own: mine.length > 0 || !!old?.own, others: commits.length > mine.length || !!old?.others, lastOwn: maxIso(old?.lastOwn ?? null, mine.reduce<string | null>((a, c) => maxIso(a, c.date), null)), checked: true };
  }
  const unchecked = Object.values(attribution).filter((a) => !a.checked).length;
  if (unchecked) limitations.push(`${unchecked} area(s) not attributed (per-repository query budget).`);

  return {
    ...base, headSha: head.sha, treeSha: head.treeSha, languages: summary.languages, pathSignals: summary.signals, files, attribution, involvement: inv,
    // A sampled commit history is a recorded limitation, not an incomplete scan: every area was still seen and attributed.
    status: tree.truncated || skipped || unchecked ? "partial" : "complete", limitations, calls,
  };
}
