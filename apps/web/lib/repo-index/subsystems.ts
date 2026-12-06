/**
 * Practical subsystem grouping. Signals, strongest first: owner mapping (explicit) > package boundary (manifest
 * directory) > directory layout. Anything that cannot be grouped confidently is labelled low-confidence with the
 * reason, never silently merged. Dependency edges come only from imports that resolve to a file in the same snapshot.
 */
import { createHash } from "node:crypto";
import { globToRegExp } from "./classify";
import { CONTENT_EXCLUDED, PIPELINE_VERSION, type IndexedFile, type SubsystemInfo } from "./types";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const PACKAGE_FILE = /(^|\/)(package\.json|go\.mod|pyproject\.toml|Cargo\.toml|platformio\.ini|CMakeLists\.txt)$|\.(csproj|fsproj|ioc)$/;
const CONTAINERS = new Set(["apps", "packages", "services", "cmd", "modules", "libs", "projects", "crates", "plugins"]);
const SRC_ROOTS = new Set(["src", "lib", "app", "internal", "pkg", "source", "sources"]);
const dirname = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

/**
 * Owner mapping precedence is the MOST SPECIFIC matching glob (most literal characters), then the subsystem name. It never
 * depends on object key order: the map is stored as jsonb, which does not preserve insertion order.
 */
interface Rule { name: string; re: RegExp; specificity: number }
function compileRules(explicit: Record<string, string[]>): Rule[] {
  const rules: Rule[] = [];
  for (const [name, globs] of Object.entries(explicit)) for (const g of globs) rules.push({ name, re: globToRegExp(g), specificity: g.replace(/[*?]/g, "").length });
  return rules.sort((a, b) => b.specificity - a.specificity || a.name.localeCompare(b.name));
}
function explicitMatch(path: string, rules: readonly Rule[]): string | undefined {
  for (const r of rules) if (r.re.test(path)) return r.name;
  return undefined;
}

export interface Assignment { name: string; basis: SubsystemInfo["basis"] }

export function assignSubsystems(files: readonly IndexedFile[], explicit: Record<string, string[]> = {}): Map<string, Assignment> {
  const considered = files.filter((f) => !CONTENT_EXCLUDED.has(f.category) && f.status !== "excluded");
  const pkgDirs = new Set<string>();
  for (const f of considered) if (PACKAGE_FILE.test(f.path)) { const d = dirname(f.path); if (d) pkgDirs.add(d); }
  const out = new Map<string, Assignment>();
  const rules = compileRules(explicit);
  for (const f of considered) {
    const hit = explicitMatch(f.path, rules);
    if (hit) { out.set(f.path, { name: hit, basis: "explicit" }); continue; }
    let d = dirname(f.path), pkg = "";
    while (d) { if (pkgDirs.has(d)) { pkg = d; break; } d = dirname(d); }
    if (pkg) { out.set(f.path, { name: pkg, basis: "package" }); continue; }
    const segs = dirname(f.path).split("/").filter(Boolean);
    if (!segs.length) { out.set(f.path, { name: "(root)", basis: "fallback" }); continue; }
    const take = (CONTAINERS.has(segs[0]) || (SRC_ROOTS.has(segs[0]) && segs.length > 1)) && segs.length > 1 ? 2 : 1;
    out.set(f.path, { name: segs.slice(0, take).join("/"), basis: "directory" });
  }
  return out;
}

const TS_EXT = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", "/index.ts", "/index.tsx", "/index.js"];
function normalise(p: string): string | null {
  const out: string[] = [];
  for (const s of p.split("/")) { if (s === "." || s === "") continue; if (s === "..") { if (!out.length) return null; out.pop(); } else out.push(s); }
  return out.join("/");
}

/** Resolves an import to a file path inside the snapshot, or null (external, alias, or ambiguous). Never touches the filesystem. */
export function resolveImport(from: string, spec: string, language: string | null, paths: ReadonlySet<string>, byBase: ReadonlyMap<string, string[]>): string | null {
  const dir = dirname(from);
  if (language === "typescript" || language === "javascript") {
    if (!spec.startsWith(".")) return null;
    const base = normalise(`${dir}/${spec}`); if (base === null) return null;
    for (const e of TS_EXT) if (paths.has(base + e)) return base + e;
    return null;
  }
  if (language === "python") {
    if (spec.startsWith(".")) {
      const dots = /^\.+/.exec(spec)![0].length; let d = dir; for (let i = 1; i < dots; i++) d = dirname(d);
      const rest = spec.slice(dots).replace(/\./g, "/"); const base = normalise(`${d}/${rest}`); if (base === null) return null;
      for (const c of [`${base}.py`, `${base}/__init__.py`]) if (paths.has(c)) return c;
      return null;
    }
    const rel = spec.replace(/\./g, "/");
    for (const root of ["", "src/"]) for (const c of [`${root}${rel}.py`, `${root}${rel}/__init__.py`]) if (paths.has(c)) return c;
    return null;
  }
  if (language === "c" || language === "cpp") {
    const direct = normalise(`${dir}/${spec}`); if (direct && paths.has(direct)) return direct;
    const cands = byBase.get(spec.slice(spec.lastIndexOf("/") + 1)); return cands && cands.length === 1 ? cands[0] : null; // ambiguous basenames stay unresolved
  }
  if (language === "go") {
    const parts = spec.split("/"); if (parts.length < 2) return null;
    for (let i = 0; i < parts.length - 1; i++) { const suffix = parts.slice(i).join("/"); for (const p of paths) if (p.endsWith(".go") && dirname(p).endsWith(suffix) && !p.endsWith("_test.go")) return p; }
    return null;
  }
  return null;
}

export function buildSubsystems(files: readonly IndexedFile[], explicit: Record<string, string[]> = {}): { subsystems: SubsystemInfo[]; edges: { from: string; to: string; via: number }[]; assignment: Map<string, Assignment> } {
  const assignment = assignSubsystems(files, explicit);
  const paths = new Set(files.map((f) => f.path));
  const byBase = new Map<string, string[]>();
  for (const f of files) { const b = f.path.slice(f.path.lastIndexOf("/") + 1); (byBase.get(b) ?? byBase.set(b, []).get(b)!).push(f.path); }
  const lang = new Map(files.map((f) => [f.path, f.language]));
  const edgeCount = new Map<string, number>();
  for (const f of files) {
    const a = assignment.get(f.path); if (!a || !f.analysis) continue;
    for (const imp of f.analysis.imports) {
      const target = resolveImport(f.path, imp.spec, lang.get(f.path) ?? null, paths, byBase); const b = target ? assignment.get(target) : undefined;
      if (b && b.name !== a.name) edgeCount.set(`${a.name}\0${b.name}`, (edgeCount.get(`${a.name}\0${b.name}`) ?? 0) + 1);
    }
  }
  const edges = [...edgeCount].map(([k, via]) => { const [from, to] = k.split("\0"); return { from, to, via }; }).sort((x, y) => x.from.localeCompare(y.from) || x.to.localeCompare(y.to));
  const group = new Map<string, IndexedFile[]>();
  for (const f of files) { const a = assignment.get(f.path); if (a) (group.get(a.name) ?? group.set(a.name, []).get(a.name)!).push(f); }
  const deps = new Map<string, string[]>(); for (const e of edges) (deps.get(e.from) ?? deps.set(e.from, []).get(e.from)!).push(e.to);
  const edgeSet = new Set(edges.map((e) => `${e.from}\0${e.to}`));
  const hashOf = new Map<string, string>();
  for (const [name, fs] of group) hashOf.set(name, sha([...fs].sort((a, b) => a.path.localeCompare(b.path)).map((f) => `${f.path}\0${f.blobSha}`).join("\n")));
  const transitive = (name: string) => { const seen = new Set<string>(); const stack = [...(deps.get(name) ?? [])]; while (stack.length) { const n = stack.pop()!; if (n === name || seen.has(n)) continue; seen.add(n); stack.push(...(deps.get(n) ?? [])); } return [...seen].sort(); };
  const subsystems: SubsystemInfo[] = [...group].sort(([a], [b]) => a.localeCompare(b)).map(([name, fs]) => {
    const bases = new Set(fs.map((f) => assignment.get(f.path)!.basis));
    const basis = bases.has("explicit") ? "explicit" : bases.has("package") && !bases.has("directory") ? "package" : bases.has("fallback") && bases.size === 1 ? "fallback" : bases.has("package") ? "package" : "directory";
    const languages = [...new Set(fs.map((f) => f.language).filter((l): l is string => !!l && !["json", "yaml", "markdown", "toml"].includes(l)))].sort();
    const categories: SubsystemInfo["categories"] = {}; for (const f of fs) categories[f.category] = (categories[f.category] ?? 0) + 1;
    const ambiguities: string[] = [];
    if (name === "(root)") ambiguities.push("Root-level files do not belong to a clear subsystem.");
    const cyc = (deps.get(name) ?? []).filter((d) => edgeSet.has(`${d}\0${name}`)); if (cyc.length) ambiguities.push(`Mutual dependency with ${cyc.join(", ")}: the boundary between them may be artificial.`);
    if (basis === "directory" && languages.length >= 3) ambiguities.push(`Directory mixes ${languages.length} languages: it may contain several subsystems.`);
    if (basis === "directory" && fs.length === 1) ambiguities.push("Single-file group: may belong with a neighbouring subsystem.");
    // An owner mapping is a decision, not a guess: mutual dependencies stay listed as ambiguities but do not downgrade it.
    const confidence = basis === "explicit" ? "high" : ambiguities.length ? "low" : basis === "package" ? "high" : "medium";
    const t = transitive(name);
    return {
      name, paths: [...new Set(fs.map((f) => dirname(f.path)))].sort().slice(0, 50), files: fs.length, languages, categories, basis, confidence, ambiguities,
      dependsOn: [...new Set(deps.get(name) ?? [])].sort(), contentHash: hashOf.get(name)!,
      analysisKey: sha(JSON.stringify([PIPELINE_VERSION, hashOf.get(name), t.map((d) => [d, hashOf.get(d)])])),
    };
  });
  return { subsystems, edges, assignment };
}
