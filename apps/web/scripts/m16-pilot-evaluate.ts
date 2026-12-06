/**
 * M16 pilot evaluation pack. READ-ONLY: no model call, no network, never changes evidence state (everything stays pending owner approval).
 *   PILOT_DATABASE_URL=<local pilot db> node node_modules/tsx/dist/cli.mjs scripts/m16-pilot-evaluate.ts [rev=478cb6a]
 * Writes docs/m16/pilot/runs/evaluation-<stamp>.md: usage and attempts, then every extracted accomplishment in human-readable form with its
 * supporting evidence (each cited line range re-read from git at the pinned commit), automatic grounding checks, gold-set matches (original and
 * narrowed), git authorship hints, and what the owner must confirm. Technical-accuracy and usefulness judgements are written by the reviewer
 * after reading this pack; this script only assembles the facts.
 */
import "dotenv/config";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { KIND_SEMANTICS } from "../lib/repo-ai/ownership";
import { authorLogArgs, countAuthors } from "../lib/repo-ai/git-authors";
import { loadContributions } from "../lib/repo-ai/workflow";
import { APPROVED } from "./m16-pilot-config";

const url = process.env.PILOT_DATABASE_URL ?? "";
if (!/@(127\.0\.0\.1|localhost):\d+\/[^/]*pilot/.test(url)) { console.error("REFUSED: PILOT_DATABASE_URL must be the local pilot database."); process.exit(3); }
const rev = process.argv[2] ?? "478cb6a";
const OWNER = "00000000-0000-0000-0000-000000000001";
const git = (a: string[]) => { try { return execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 26 }); } catch { return null; } };
const RUNS = "docs/m16/pilot/runs";

interface Attempt { n: number; unit: string; ok: boolean; error: string | null; servedModel: string | null; modelVerified: boolean | null; effort: string | null; inputTokens: number; cachedInputTokens: number; outputTokens: number; reasoningTokens: number; latencyMs: number; remainingOutputBefore: number }
type Gold = { gold: { id: string; title: string; paths: string[] }[]; negatives: { id: string; title: string; paths: string[] }[] };

async function main() {
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  const files = (() => { try { return readdirSync(RUNS).filter((f) => f.startsWith("attempts-")).sort(); } catch { return []; } })();
  const attempts: (Attempt & { file: string })[] = files.flatMap((f) => (JSON.parse(readFileSync(`${RUNS}/${f}`, "utf8")) as Attempt[]).map((a) => ({ ...a, file: f })));
  const narrowed = JSON.parse(readFileSync("docs/m16/pilot/prorez-pilot-gold-set.json", "utf8")) as Gold;
  const original = JSON.parse(readFileSync("docs/m16/pilot/prorez-pilot-gold-set.original.json", "utf8")) as Gold;
  const items = await loadContributions(db, OWNER, { origin: "ai_extracted" });
  const jobs = await db.repositorySyncJob.findMany({ where: { userId: OWNER, kind: "analyze" }, orderBy: { createdAt: "asc" }, select: { id: true, status: true, error: true, usage: true, attempts: true, createdAt: true } });
  const out: string[] = [];
  const P = (s = "") => out.push(s);
  const sum = (k: keyof Attempt) => attempts.reduce((n, a) => n + (Number(a[k]) || 0), 0);

  P(`# M16 pilot evaluation pack (${new Date().toISOString()})`);
  P(`Config: provider ${APPROVED.provider}, model ${APPROVED.model}, effort ${APPROVED.effort}, commit ${rev}. All ${items.length} extracted item(s) are **pending owner approval**; nothing here approves, rejects or edits evidence.\n`);
  P("## Provider attempts and usage (measured by the Codex CLI, recorded per attempt)");
  if (!attempts.length) P("No provider attempts recorded.");
  else {
    P("| # | unit | ok | served model (verified) | effort | input | cached in | output (incl. reasoning) | reasoning | latency ms | output budget left before |");
    P("|---|---|---|---|---|---|---|---|---|---|---|");
    for (const a of attempts) P(`| ${a.n} | ${a.unit} | ${a.ok ? "yes" : "NO: " + (a.error ?? "").slice(0, 80)} | ${a.servedModel ?? "(not reported)"} (${a.modelVerified ? "yes" : "no"}) | ${a.effort ?? "?"} | ${a.inputTokens} | ${a.cachedInputTokens} | ${a.outputTokens} | ${a.reasoningTokens} | ${a.latencyMs} | ${a.remainingOutputBefore} |`);
    P(`\nTotals: attempts ${attempts.length} (successful ${attempts.filter((a) => a.ok).length}), input ${sum("inputTokens")} of ${APPROVED.maxInputTokens}, output+reasoning ${sum("outputTokens")} of ${APPROVED.maxOutputTokens} (reasoning ${sum("reasoningTokens")}), latency ${sum("latencyMs")} ms.`);
  }
  P("\n## Analysis jobs and cache reuse");
  for (const j of jobs) { const u = (j.usage ?? {}) as { calls?: number; cache?: { hits?: number; misses?: number } }; P(`- ${j.createdAt.toISOString()} ${j.status} (job attempts ${j.attempts}) calls=${u.calls ?? "?"} cache hits=${u.cache?.hits ?? "?"} misses=${u.cache?.misses ?? "?"}${j.error ? ` note: ${j.error.slice(0, 160)}` : ""}`); }

  P(`\n## Extracted accomplishments (${items.length})`);
  const matched = (g: Gold, paths: string[]) => g.gold.filter((x) => x.paths.some((p) => paths.includes(p))).map((x) => x.id);
  const traps = (paths: string[]) => narrowed.negatives.filter((x) => x.paths.some((p) => paths.includes(p))).map((x) => x.id);
  const hit = { original: new Set<string>(), narrowed: new Set<string>() };
  for (const [i, c] of items.entries()) {
    const srcs = c.claims.flatMap((x) => x.sources).filter((s) => s.path);
    const paths = [...new Set(srcs.map((s) => s.path!))];
    for (const id of matched(original, paths)) hit.original.add(id);
    for (const id of matched(narrowed, paths)) hit.narrowed.add(id);
    P(`\n### ${i + 1}. ${c.title}`);
    P(`- Subsystem: ${c.subsystem ?? "(none)"} · state: **${c.state}** · implementation status: ${c.implementationStatus} · confidence: ${c.confidence ?? "n/a"} · eligible for résumés: ${c.eligible ? "yes" : "no (" + c.reason + ")"}`);
    if (c.detail.problem) P(`- Problem: ${c.detail.problem}`);
    if (c.detail.action) P(`- What the code does: ${c.detail.action}`);
    if (c.detail.mechanism) P(`- Design decisions: ${c.detail.mechanism}`);
    if (c.detail.outcome) P(`- Outcome: ${c.detail.outcome}`);
    if (c.detail.validation) P(`- Validation: ${c.detail.validation}${c.detail.validationExecuted ? ` (${c.detail.validationExecuted})` : ""}`);
    if (c.detail.technologies.length) P(`- Technologies: ${c.detail.technologies.map((t) => `${t.name} [${t.evidence}]`).join(", ")}`);
    if (c.competencies.length) P(`- Competencies (inferred): ${c.competencies.join(", ")}`);
    const metrics = c.claims.flatMap((x) => x.metrics); if (metrics.length) P(`- Metrics: ${metrics.map((m) => `${m.name} "${m.originalText}" (${m.provenance}, ${m.qualifier})`).join("; ")}`);
    if (c.detail.limitations.length) P(`- Limits stated by the model: ${c.detail.limitations.join("; ")}`);
    if (c.detail.inferences.length) P(`- Model inferences (not evidence): ${c.detail.inferences.join("; ")}`);
    P(`- Claims (${c.claims.length}; all ${c.claims.every((x) => x.verification === "needs_review" || x.verification === "extracted") ? "pending" : "NOT ALL PENDING"}):`);
    for (const cl of c.claims) {
      P(`  - [${cl.type}] ${cl.statement}`);
      for (const s of cl.sources.filter((x) => x.path)) {
        const text = git(["show", `${rev}:${s.path}`]); const range = /^(\d+)(?:-(\d+))?$/.exec(s.lines ?? "");
        if (text === null) { P(`    - ${s.path}:${s.lines ?? "?"} **FILE NOT FOUND at ${rev}**`); continue; }
        const L = text.split("\n"); const a = range ? Number(range[1]) : null; const b = range ? Number(range[2] ?? range[1]) : null;
        const ok = a !== null && b !== null && a >= 1 && b <= L.length && a <= b;
        P(`    - ${s.path}:${s.lines ?? "?"} (${s.role}) ${ok ? "range valid" : "**RANGE INVALID**"}${ok ? "\n      > " + L.slice(a! - 1, Math.min(b!, a! + 5)).map((l) => l.trim().slice(0, 140)).join("\n      > ") : ""}`);
      }
    }
    P(`- Gold match: original ${matched(original, paths).join(", ") || "none"} · narrowed ${matched(narrowed, paths).join(", ") || "none"} · negative-trap paths: ${traps(paths).join(", ") || "none"}`);
    const authors = paths.map((p) => `${p.split("/").pop()}: ${countAuthors(git(authorLogArgs(rev, p))).map(([k, v]) => `${k} ${v}`).join(", ") || "no history"}`);
    P(`- Git authorship hint (commits touching the cited files; NOT a confirmation): ${authors.join(" | ")}`);
    P(`- Owner must confirm before use: (1) the facts above are true (approve claims); (2) your role: choose one of ${Object.values(KIND_SEMANTICS).filter((k) => k.involvement !== "unknown").map((k) => `"${k.label}"`).join(", ")}; (3) disclosure (public/confidential); until then ownership is \`${c.ownership}\`, so the item cannot reach a résumé.`);
  }
  P("\n## Gold-set coverage (path overlap only; whether a hit is a *valuable accomplishment* needs the reviewer's label)");
  for (const [name, g, h] of [["narrowed", narrowed, hit.narrowed], ["original", original, hit.original]] as const) P(`- ${name}: matched ${h.size}/${g.gold.length} (${[...h].join(", ") || "none"}); unmatched ${g.gold.filter((x) => !h.has(x.id)).map((x) => x.id).join(", ") || "none"}`);
  mkdirSync(RUNS, { recursive: true });
  const f = `${RUNS}/evaluation-${new Date().toISOString().replace(/[:.]/g, "-")}.md`;
  writeFileSync(f, out.join("\n") + "\n"); console.log(out.join("\n")); console.log(`\nsaved ${f}`);
  await db.$disconnect();
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
