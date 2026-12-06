/**
 * M16E deterministic repository index: the contract M16F consumes. Everything here is derived by pattern
 * matching over file text. No code is executed, no dependency is installed, no repository-provided script or
 * configuration changes analysis behaviour. Observations are FACTS ABOUT THE SOURCE TEXT, not accomplishments,
 * and never carry personal ownership.
 */
export const PIPELINE_VERSION = 1;

export const FILE_CATEGORIES = [
  "source", "firmware", "test", "build", "dependencies", "infrastructure", "ci", "docs", "benchmark", "generated", "vendored", "sensitive", "binary", "other",
] as const;
export type FileCategory = (typeof FILE_CATEGORIES)[number];

/** Categories whose content is never fetched, stored or analysed (the path is still inventoried). */
export const CONTENT_EXCLUDED: ReadonlySet<FileCategory> = new Set(["generated", "vendored", "sensitive", "binary"]);

export interface TreeEntry { path: string; blobSha: string; size: number }

export type FileStatus = "analyzed" | "excluded" | "skipped_size" | "skipped_budget" | "unsupported" | "unreadable";
export interface InventoryFile { path: string; blobSha: string; size: number; category: FileCategory; language: string | null; status: FileStatus; reason?: string }

/** `declared` = named in a manifest; `present` = exists in the tree; `referenced` = appears in source text. None implies behaviour. */
export type EvidenceLevel = "declared" | "present" | "referenced";

export type ObservationKind =
  | "language" | "dependency" | "import" | "symbol" | "api_route" | "api_definition" | "db_object" | "test_case" | "ci_workflow" | "ci_step"
  | "deploy_config" | "build_target" | "rtos_config" | "rtos_primitive" | "peripheral" | "interrupt" | "doc_heading";

export interface SourceRef { path: string; blobSha: string; lineStart: number; lineEnd: number }
export interface Observation {
  kind: ObservationKind;
  /** Identifier or short factual text (<=120 chars). Never source snippets, never secrets. */
  name: string;
  detail?: string;
  evidence: EvidenceLevel;
  /** Standing caveat for this kind (e.g. "test present; not executed"). */
  caveat?: string;
  ref: SourceRef;
}
export interface Symbol { name: string; kind: "function" | "class" | "interface" | "type" | "enum" | "struct" | "method" | "task" | "isr" | "table" | "view" | "other"; line: number; exported?: boolean }

export interface FileAnalysis { symbols: Symbol[]; imports: { spec: string; line: number; relative: boolean }[]; observations: Observation[]; truncated: boolean }

export interface IndexedFile extends InventoryFile { analysis?: FileAnalysis; subsystem?: string }

export interface SubsystemInfo {
  name: string;
  paths: string[];
  files: number;
  languages: string[];
  categories: Partial<Record<FileCategory, number>>;
  /** explicit (owner mapping) > package (manifest boundary) > directory (layout heuristic) > fallback. */
  basis: "explicit" | "package" | "directory" | "fallback";
  confidence: "high" | "medium" | "low";
  ambiguities: string[];
  dependsOn: string[];
  contentHash: string;
  /** contentHash + the contentHash of every subsystem it depends on (transitively): the cache key M16F will use. */
  analysisKey: string;
}

export interface RepositoryIndex {
  pipelineVersion: number;
  repository: { owner: string; name: string };
  branch: string;
  commitSha: string;
  treeSha: string;
  /** complete = every non-excluded file within budget was analysed; partial = see limitations. */
  status: "complete" | "partial";
  limitations: string[];
  files: IndexedFile[];
  subsystems: SubsystemInfo[];
  /** Subsystem-level edges derived from resolved relative imports. */
  edges: { from: string; to: string; via: number }[];
  languages: Record<string, number>;
  stats: { files: number; analyzed: number; excluded: number; skipped: number; fetched: number; reused: number; bytesFetched: number; observations: number };
}

export interface BuildLimits { maxEntries: number; maxFileBytes: number; maxTotalBytes: number; maxFetches: number; maxObservationsPerFile: number; maxIndexBytes: number }
export const DEFAULT_LIMITS: BuildLimits = { maxEntries: 20_000, maxFileBytes: 200_000, maxTotalBytes: 25_000_000, maxFetches: 1_500, maxObservationsPerFile: 120, maxIndexBytes: 8_000_000 };
