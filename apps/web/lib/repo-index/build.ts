/**
 * Builds one immutable repository index from ONE commit's tree. Files from different revisions are never mixed:
 * reused analyses are matched by content (git blob sha), so a reused entry is by definition identical text.
 */
import { classify, languageOf, matchesAny, safeRepoPath } from "./classify";
import { analyzeFile, isAnalyzable, SUPPORTED_LANGUAGES } from "./extract";
import { buildSubsystems, resolveImport } from "./subsystems";
import { CONTENT_EXCLUDED, DEFAULT_LIMITS, PIPELINE_VERSION, type BuildLimits, type FileCategory, type IndexedFile, type RepositoryIndex, type TreeEntry } from "./types";

export class CancelledError extends Error { constructor() { super("cancelled"); } }

export interface BuildInput {
  repository: { owner: string; name: string };
  branch: string; commitSha: string; treeSha: string;
  /** The provider reported a truncated tree: the file list itself is incomplete. */
  treeTruncated?: boolean;
  entries: readonly TreeEntry[];
  /** Returns file text, or null when it cannot be read. Called only for files that need analysis. */
  readBlob: (path: string, blobSha: string) => Promise<string | null>;
  previous?: RepositoryIndex | null;
  limits?: Partial<BuildLimits>;
  excludeGlobs?: readonly string[];
  subsystemMap?: Record<string, string[]>;
  knownSecrets?: readonly string[];
  shouldCancel?: () => boolean | Promise<boolean>;
  onProgress?: (p: { phase: string; done: number; total: number }) => void | Promise<void>;
}

export type IncrementalMode = "full" | "incremental" | "reuse_all";
export interface ChangeSet { added: string[]; modified: string[]; deleted: string[]; renamed: { from: string; to: string }[]; unchanged: number; subsystemsAdded: string[]; subsystemsRemoved: string[]; subsystemsChanged: string[]; subsystemsAffected: string[] }
export interface BuildResult { index: RepositoryIndex; changes: ChangeSet; mode: IncrementalMode; modeReason: string }

const PRIORITY: Record<FileCategory, number> = { dependencies: 0, ci: 1, build: 2, firmware: 3, source: 4, infrastructure: 5, test: 6, benchmark: 7, docs: 8, other: 9, generated: 10, vendored: 10, sensitive: 10, binary: 10 };
/** A previous index larger than this share of changed files gives no benefit and is not trusted for reuse. */
const FULL_RESCAN_RATIO = 0.6;

const looksBinary = (s: string) => s.slice(0, 8000).includes("\u0000");

function previousUsable(prev: RepositoryIndex | null | undefined): prev is RepositoryIndex {
  return !!prev && prev.pipelineVersion === PIPELINE_VERSION && Array.isArray(prev.files) && prev.files.every((f) => typeof f?.path === "string" && typeof f.blobSha === "string");
}

export function diffFiles(prev: readonly Pick<IndexedFile, "path" | "blobSha">[], next: readonly Pick<IndexedFile, "path" | "blobSha">[]) {
  const p = new Map(prev.map((f) => [f.path, f.blobSha])), n = new Map(next.map((f) => [f.path, f.blobSha]));
  const added: string[] = [], modified: string[] = [], deleted: string[] = []; let unchanged = 0;
  for (const [path, sha] of n) { const o = p.get(path); if (o === undefined) added.push(path); else if (o !== sha) modified.push(path); else unchanged++; }
  for (const path of p.keys()) if (!n.has(path)) deleted.push(path);
  // Rename = a deleted path and an added path with the same content hash (1:1 by sorted order for duplicates).
  const delByBlob = new Map<string, string[]>(); for (const d of deleted.sort()) (delByBlob.get(p.get(d)!) ?? delByBlob.set(p.get(d)!, []).get(p.get(d)!)!).push(d);
  const renamed: { from: string; to: string }[] = []; const renamedFrom = new Set<string>(), renamedTo = new Set<string>();
  for (const a of added.sort()) { const q = delByBlob.get(n.get(a)!); const from = q?.shift(); if (from) { renamed.push({ from, to: a }); renamedFrom.add(from); renamedTo.add(a); } }
  return { added: added.filter((x) => !renamedTo.has(x)), modified: modified.sort(), deleted: deleted.filter((x) => !renamedFrom.has(x)), renamed, unchanged };
}

export async function buildIndex(input: BuildInput): Promise<BuildResult> {
  const limits = { ...DEFAULT_LIMITS, ...input.limits };
  const exclude = input.excludeGlobs ?? [];
  const limitations: string[] = []; const incomplete: string[] = [];
  const stats = { files: 0, analyzed: 0, excluded: 0, skipped: 0, fetched: 0, reused: 0, bytesFetched: 0, observations: 0 };

  if (input.treeTruncated) incomplete.push("The provider truncated the file tree; files beyond its limit are unknown.");

  // 1. Inventory (paths validated; unsafe or duplicate paths dropped, never used for I/O).
  const seen = new Set<string>(); let unsafe = 0;
  let entries = input.entries.filter((e) => { if (!safeRepoPath(e.path) || !/^[0-9a-f]{40}$/.test(e.blobSha) || seen.has(e.path)) { unsafe++; return false; } seen.add(e.path); return true; });
  if (unsafe) limitations.push(`${unsafe} entries with unsafe/duplicate paths or invalid hashes were ignored.`);
  if (entries.length > limits.maxEntries) {
    entries = [...entries].sort((a, b) => PRIORITY[classify(a.path)] - PRIORITY[classify(b.path)] || a.path.localeCompare(b.path)).slice(0, limits.maxEntries);
    incomplete.push(`Repository has more than ${limits.maxEntries} files; lowest-priority files were not inventoried.`);
  }
  const files: IndexedFile[] = entries.map((e) => {
    const category = classify(e.path); const language = languageOf(e.path);
    const base = { path: e.path, blobSha: e.blobSha, size: e.size, category, language };
    if (matchesAny(e.path, exclude)) return { ...base, status: "excluded" as const, reason: "excluded by owner" };
    if (CONTENT_EXCLUDED.has(category)) return { ...base, status: "excluded" as const, reason: category };
    if (!isAnalyzable(e.path, language, category)) return { ...base, status: "unsupported" as const, reason: language ? `no extractor for ${language}` : "no extractor" };
    if (e.size > limits.maxFileBytes) return { ...base, status: "skipped_size" as const, reason: `larger than ${limits.maxFileBytes} bytes` };
    return { ...base, status: "analyzed" as const };
  }).sort((a, b) => a.path.localeCompare(b.path));

  // 2. Change detection against the previous index (content hashes only).
  const prev = previousUsable(input.previous) ? input.previous : null;
  const prevFiles = prev?.files ?? [];
  const diff = diffFiles(prevFiles, files);
  let mode: IncrementalMode = "full", modeReason = input.previous ? "previous index unusable (pipeline version or shape differs)" : "no previous index";
  const reusable = new Map<string, IndexedFile>(); // blobSha -> analysed previous file
  if (prev) {
    const changed = diff.added.length + diff.modified.length + diff.deleted.length + diff.renamed.length;
    if (prevFiles.length && changed / Math.max(prevFiles.length, files.length) > FULL_RESCAN_RATIO) { mode = "full"; modeReason = `${changed} of ${Math.max(prevFiles.length, files.length)} files changed (>${FULL_RESCAN_RATIO * 100}%): bounded full rescan`; }
    else {
      for (const f of prevFiles) if (f.analysis && f.status === "analyzed" && !reusable.has(f.blobSha)) reusable.set(f.blobSha, f);
      mode = changed === 0 && prev.branch === input.branch && prev.commitSha === input.commitSha ? "reuse_all" : "incremental";
      modeReason = changed === 0 ? "no file content changed" : `${changed} changed files; ${diff.unchanged} reused by content hash`;
    }
  }

  // 3. Analyse: reuse by content, fetch the rest within budget in priority order.
  const todo: IndexedFile[] = [];
  for (const f of files) {
    if (f.status !== "analyzed") continue;
    const old = reusable.get(f.blobSha);
    if (old?.analysis) {
      // Same content, possibly a new path (rename): rewrite source references to the current path.
      f.analysis = { ...old.analysis, observations: old.analysis.observations.map((o) => ({ ...o, ref: { ...o.ref, path: f.path } })) };
      stats.reused++;
    } else todo.push(f);
  }
  todo.sort((a, b) => PRIORITY[a.category] - PRIORITY[b.category] || a.size - b.size || a.path.localeCompare(b.path));
  let budgetHit = false;
  for (let i = 0; i < todo.length; i++) {
    const f = todo[i];
    if (await input.shouldCancel?.()) throw new CancelledError();
    if (stats.fetched >= limits.maxFetches || stats.bytesFetched + f.size > limits.maxTotalBytes) { f.status = "skipped_budget"; f.reason = "analysis budget reached"; budgetHit = true; continue; }
    if (i % 25 === 0) await input.onProgress?.({ phase: "analyze", done: i, total: todo.length });
    const text = await input.readBlob(f.path, f.blobSha);
    stats.fetched++; stats.bytesFetched += f.size;
    if (text === null) { f.status = "unreadable"; f.reason = "could not be read"; incomplete.push(`Some files could not be read (e.g. ${f.path}).`); continue; }
    if (looksBinary(text)) { f.status = "excluded"; f.reason = "binary"; f.category = "binary"; continue; }
    f.analysis = analyzeFile(f.path, f.blobSha, text, f.language, { maxObservations: limits.maxObservationsPerFile, knownSecrets: input.knownSecrets });
  }
  if (budgetHit) incomplete.push(`Analysis budget reached (${limits.maxFetches} files / ${limits.maxTotalBytes} bytes); remaining files were inventoried only.`);
  await input.onProgress?.({ phase: "analyze", done: todo.length, total: todo.length });

  // 4. Subsystems and edges.
  const { subsystems, edges, assignment } = buildSubsystems(files, input.subsystemMap);
  for (const f of files) { const a = assignment.get(f.path); if (a) f.subsystem = a.name; }

  // 5. Index size bound: drop observation detail from the lowest-priority files first.
  const size = () => JSON.stringify(files).length;
  if (size() > limits.maxIndexBytes) {
    for (const f of [...files].sort((a, b) => PRIORITY[b.category] - PRIORITY[a.category])) { if (size() <= limits.maxIndexBytes) break; if (f.analysis) { f.analysis = { symbols: [], imports: [], observations: [], truncated: true }; } }
    incomplete.push("Index exceeded its size cap; detail for lowest-priority files was dropped.");
  }

  const languages: Record<string, number> = {};
  for (const f of files) { if (f.status === "excluded") stats.excluded++; if (f.status === "skipped_size" || f.status === "skipped_budget" || f.status === "unreadable") stats.skipped++; if (f.analysis) { stats.analyzed++; stats.observations += f.analysis.observations.length; } if (f.language && !CONTENT_EXCLUDED.has(f.category) && f.status !== "excluded") languages[f.language] = (languages[f.language] ?? 0) + 1; }
  stats.files = files.length;
  const unsupported = Object.entries(languages).filter(([l]) => !SUPPORTED_LANGUAGES.includes(l)).map(([l, n]) => `${l} (${n})`);
  if (unsupported.length) limitations.push(`Inventoried without symbol extraction: ${unsupported.join(", ")}.`);
  limitations.push("Observations are facts about source text. Dependencies are declarations, tests are not run, documentation is not implementation; no ownership is inferred.");

  const index: RepositoryIndex = {
    pipelineVersion: PIPELINE_VERSION, repository: input.repository, branch: input.branch, commitSha: input.commitSha, treeSha: input.treeSha,
    status: incomplete.length ? "partial" : "complete", limitations: [...incomplete, ...limitations], files, subsystems, edges, languages, stats,
  };

  // 6. Change set including subsystems whose dependencies changed.
  const prevSub = new Map((prev?.subsystems ?? []).map((s) => [s.name, s])); const nowSub = new Map(subsystems.map((s) => [s.name, s]));
  const subsystemsAdded = subsystems.filter((s) => prev && !prevSub.has(s.name)).map((s) => s.name);
  const subsystemsRemoved = [...prevSub.keys()].filter((n) => !nowSub.has(n)).sort();
  const subsystemsChanged = subsystems.filter((s) => prevSub.has(s.name) && prevSub.get(s.name)!.contentHash !== s.contentHash).map((s) => s.name);
  const subsystemsAffected = subsystems.filter((s) => prevSub.has(s.name) && prevSub.get(s.name)!.contentHash === s.contentHash && prevSub.get(s.name)!.analysisKey !== s.analysisKey).map((s) => s.name);
  return { index, mode, modeReason, changes: { ...diff, subsystemsAdded, subsystemsRemoved, subsystemsChanged, subsystemsAffected } };
}

/**
 * M16F source selection contract: given a subsystem and a byte budget, return the specific files (path + blob + line
 * hints) worth sending to a model, best first. The model never needs the whole repository.
 */
export interface SelectedSource { path: string; blobSha: string; size: number; category: FileCategory; lines: [number, number][]; reason: string }
/** Share of a subsystem's byte budget one file may use. Shared by selection and transmission so they cannot disagree. */
export const PER_FILE_SHARE = 3;
export const perFileCap = (maxBytes: number) => Math.floor(maxBytes / PER_FILE_SHARE);
export function selectSources(index: RepositoryIndex, subsystem: string, opts: { maxFiles?: number; maxBytes?: number } = {}): SelectedSource[] {
  const maxFiles = opts.maxFiles ?? 12, maxBytes = opts.maxBytes ?? 60_000;
  const cand = index.files.filter((f) => f.subsystem === subsystem && f.status === "analyzed" && f.analysis);
  // Fan-in: how many other files of the same subsystem import this one. Core modules are imported; leaf helpers and type files are not the story.
  const inSub = index.files.filter((f) => f.subsystem === subsystem); const subPaths = new Set(inSub.map((f) => f.path)); const byBase = new Map<string, string[]>();
  for (const f of inSub) { const b = f.path.slice(f.path.lastIndexOf("/") + 1); (byBase.get(b) ?? byBase.set(b, []).get(b)!).push(f.path); }
  const fanIn = new Map<string, number>();
  for (const f of inSub) for (const imp of f.analysis?.imports ?? []) { const t = resolveImport(f.path, imp.spec, f.language, subPaths, byBase); if (t && t !== f.path) fanIn.set(t, (fanIn.get(t) ?? 0) + 1); }
  const typeOnly = (p: string) => /(^|\/)(types?|schemas?|constants?)\.[a-z]+$|\.d\.ts$/i.test(p);
  const score = (f: IndexedFile) => (f.category === "dependencies" || f.category === "build" ? 6 : 0) + (f.category === "source" || f.category === "firmware" ? 4 : 0) + Math.min(5, (f.analysis!.symbols.length + f.analysis!.observations.length) / 8) + Math.min(3, (fanIn.get(f.path) ?? 0) / 2) - (typeOnly(f.path) ? 3 : 0) - (f.category === "docs" ? 3 : 0) - f.size / 100_000;
  const out: SelectedSource[] = []; let bytes = 0;
  // A file is charged at most its per-file transmission cap (see PER_FILE_SHARE and buildSubsystemPayload): only that much is ever sent,
  // so one large file cannot crowd the rest of its subsystem out of the selection.
  const cap = perFileCap(maxBytes);
  for (const f of [...cand].sort((a, b) => score(b) - score(a) || a.path.localeCompare(b.path))) {
    const cost = Math.min(f.size, cap);
    if (out.length >= maxFiles || bytes + cost > maxBytes) continue;
    const lines = f.analysis!.observations.slice(0, 6).map((o) => [Math.max(1, o.ref.lineStart - 3), o.ref.lineEnd + 12] as [number, number]);
    out.push({ path: f.path, blobSha: f.blobSha, size: f.size, category: f.category, lines, reason: `${f.analysis!.symbols.length} symbols, ${f.analysis!.observations.length} observations` });
    bytes += cost;
  }
  return out;
}
