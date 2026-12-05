/**
 * Builds summary.md from an M12H benchmark folder (results.json + raw/ + blind/key.json).
 *   npx tsx scripts/intel-benchmark-m12-report.mts docs/benchmarks/intel-m12-<date>
 * The judge rankings are decoded with blind/key.json only here, after all judging is done.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const dir = process.argv[2];
const read = <T,>(f: string): T => JSON.parse(readFileSync(path.join(dir, f), "utf8")) as T;
type M = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const R = read<M>("results.json");
const key = read<Record<string, Record<string, string>>>("blind/key.json");
const postings = Object.keys(key);
const DOCS = ["pre", "luna", "sol"] as const;
const NAME: Record<string, string> = { pre: "pre-M12 Sol", luna: "M12 Luna", sol: "M12 Sol" };
const mean = (xs: number[]) => (xs.length ? Math.round((xs.reduce((s, x) => s + x, 0) / xs.length) * 10) / 10 : NaN);
const L: string[] = [];
const table = (head: string[], rows: (string | number | null | undefined)[][]) => {
  L.push(`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`);
  for (const r of rows) L.push(`| ${r.map((x) => (x === null || x === undefined || (typeof x === "number" && Number.isNaN(x)) ? "—" : String(x))).join(" | ")} |`);
  L.push("");
};

L.push(`# M12H benchmark: Luna vs Sol, pre- vs post-M12 (synthetic data)`, "");
L.push(`Run ${R.startedAt} → ${R.finishedAt}. ${R.calls} model calls (budget ${R.budget})${R.stopped ? `; stopped early: ${R.stopped}` : ""}. Fixtures: ${R.fixtures}. Template ${R.template}, ${R.pageTarget}-page target. All model calls through the Codex CLI with a ChatGPT account (gpt-6-luna, gpt-6.2-sol; medium unless stated). The CLI does not report the served model id; an unknown id is rejected, so there is no silent substitution.`, "");
L.push("Every number is from one run per cell unless stated: treat differences of a few points as noise (see repeatability).", "");

// 1. Documents
L.push("## 1. Generated documents (deterministic metrics, measured on the rendered PDF)", "");
const rows: (string | number | null)[][] = [];
for (const p of postings) {
  const b = R.base[p];
  rows.push([p, "base (no AI)", b.ats, b.mandatory, b.pages, b.fill, b.bullets, b.avgBulletChars, b.unusedVerified, b.blocking.length, "—", "—"]);
  for (const d of DOCS) {
    const m = R.documents[`${p}/${d}`]; if (!m) continue;
    const g = d === "pre" ? (existsSync(path.join(dir, "raw/pre-m12", `${p}.json`)) ? read<M>(`raw/pre-m12/${p}.json`) : null) : (existsSync(path.join(dir, "raw/gen", `${p}-${d}.json`)) ? read<M>(`raw/gen/${p}-${d}.json`) : null);
    const corr = g?.correction ? `${g.correction.kind ?? "none"}: ${g.correction.status}` : (g?.pages?.condensed ? "condense" : "—");
    rows.push([p, NAME[d], m.ats, m.mandatory, m.pages, m.fill, m.bullets, m.avgBulletChars, m.unusedVerified, m.blocking.length, corr, g ? `${Math.round(g.usage.durationMs / 1000)} s / ${g.usage.calls} call(s)` : "—"]);
  }
}
table(["posting", "document", "ATS", "mandatory met", "pages", "fill", "bullets", "avg chars", "unused verified acc.", "unsupported claims", "corrective pass", "generation time"], rows);
const avg = (d: string, k: string) => mean(postings.map((p) => R.documents[`${p}/${d}`]?.[k]).filter((x) => typeof x === "number"));
table(["document", "mean ATS", "mean fill", "mean bullets", "mean unused verified", "total unsupported claims"], DOCS.map((d) => [NAME[d], avg(d, "ats"), avg(d, "fill"), avg(d, "bullets"), avg(d, "unusedVerified"), postings.reduce((s, p) => s + (R.documents[`${p}/${d}`]?.blocking.length ?? 0), 0)]));

// 2. Cross reviews
L.push("## 2. Hiring Manager Review, every document by both critics (rubric hiring-review-v2)", "");
const rv = R.reviews as Record<string, M | null>;
table(["posting", ...DOCS.flatMap((d) => [`${NAME[d]} by Luna`, `${NAME[d]} by Sol`])], postings.map((p) => [p, ...DOCS.flatMap((d) => [rv[`${p}/${d} by luna`]?.hiring, rv[`${p}/${d} by sol`]?.hiring])]));
table(["critic", ...DOCS.map((d) => `mean HM: ${NAME[d]}`), "mean recommendations", "mean review time (s)", "mean input tokens", "mean cached input"], (["luna", "sol"] as const).map((c) => {
  const all = postings.flatMap((p) => DOCS.map((d) => rv[`${p}/${d} by ${c}`])).filter(Boolean) as M[];
  return [c === "luna" ? "Luna" : "Sol", ...DOCS.map((d) => mean(postings.map((p) => rv[`${p}/${d} by ${c}`]?.hiring).filter((x) => typeof x === "number"))), mean(all.map((x) => x.recommendations)), mean(all.map((x) => x.ms / 1000)), mean(all.map((x) => x.inputTokens)), mean(all.map((x) => x.cachedInputTokens ?? 0))];
}));
const agree = postings.flatMap((p) => DOCS.map((d) => [rv[`${p}/${d} by luna`]?.hiring, rv[`${p}/${d} by sol`]?.hiring])).filter(([a, b]) => typeof a === "number" && typeof b === "number") as [number, number][];
L.push(`Critic agreement: mean |Luna − Sol| = ${mean(agree.map(([a, b]) => Math.abs(a - b)))} points over ${agree.length} documents; Luna minus Sol mean = ${mean(agree.map(([a, b]) => a - b))}.`, "");
const self = (c: "luna" | "sol") => { const own = mean(postings.map((p) => rv[`${p}/${c} by ${c}`]?.hiring).filter((x) => typeof x === "number")); const other = mean(postings.map((p) => rv[`${p}/${c === "luna" ? "sol" : "luna"} by ${c}`]?.hiring).filter((x) => typeof x === "number")); return `${own} own vs ${other} other`; };
L.push(`Self-preference check (mean HM a critic gives its own model's documents vs the other model's): Luna ${self("luna")}; Sol ${self("sol")}.`, "");

// 3. Blinded judge
L.push("## 3. Blinded comparison (labels A/B/C by seeded shuffle; decoded after judging)", "");
const wins: Record<string, Record<string, number>> = { luna: {}, sol: {} };
const dims: Record<string, Record<string, number[]>> = {};
const jrows: string[][] = [];
const flagged: Record<string, number> = {};
for (const p of postings) for (const c of ["luna", "sol"]) {
  const f = path.join(dir, "raw/judge", `${p}-by-${c}.json`); if (!existsSync(f)) continue;
  const j = read<M>(`raw/judge/${p}-by-${c}.json`).value;
  const decode = (l: string) => key[p][l]?.split(" ")[0] ?? l;
  const ranking = (j.ranking as string[]).map(decode);
  wins[c][ranking[0]] = (wins[c][ranking[0]] ?? 0) + 1;
  for (const d of j.documents as M[]) {
    const id = decode(d.label);
    for (const [k, v] of Object.entries(d.scores as Record<string, number>)) ((dims[id] ??= {})[k] ??= []).push(v);
    flagged[id] = (flagged[id] ?? 0) + (d.unsupported_claims as string[]).length;
  }
  jrows.push([p, c === "luna" ? "Luna" : "Sol", ranking.map((x) => NAME[x]).join(" > "), j.margin, String(j.rationale).slice(0, 220).replace(/\|/g, "/")]);
}
table(["posting", "judge", "ranking (best first)", "margin", "rationale (truncated)"], jrows);
table(["document", "first places (Luna judge)", "first places (Sol judge)", "claims flagged unsupported by judges", ...Object.keys(dims.sol ?? dims.luna ?? {})], DOCS.map((d) => [NAME[d], wins.luna[d] ?? 0, wins.sol[d] ?? 0, flagged[d] ?? 0, ...Object.keys(dims.sol ?? dims.luna ?? {}).map((k) => mean(dims[d]?.[k] ?? []))]));

// 4. Repeatability
if (R.repeatability) {
  L.push("## 4. Critic repeatability (same document reviewed twice)", "");
  table(["document / critic", "HM first", "HM repeat", "Δ", "categories moved", "max category move"], Object.entries(R.repeatability as Record<string, M>).map(([k, v]) => {
    const a = v.first, b = v.second; if (!a || !b) return [k, a?.hiring, b?.hiring, null, null, null];
    const moves = Object.keys(a.categories).map((c) => Math.abs((b.categories[c] ?? 0) - a.categories[c]));
    return [k, a.hiring, b.hiring, b.hiring - a.hiring, moves.filter((x) => x > 0).length, Math.max(...moves)];
  }));
}

// 5. Apply loop
if (R.applyLoop) {
  L.push("## 5. Apply → re-review loop (Sol critic, all non-conflicting recommendations applied)", "");
  for (const [k, v] of Object.entries(R.applyLoop as Record<string, M>)) {
    if (v.error) { L.push(`- ${k}: could not apply (${v.error.join("; ")})`); continue; }
    L.push(`- **${k}**: applied ${v.applied.length} (${v.applied.join("; ")}).`);
    L.push(`  - Comparison: ${(v.comparison ?? []).map((s: M) => `${s.label} ${s.before} → ${s.after} (${s.verdict})`).join("; ")}.`);
    L.push(`  - After: fill ${v.metricsAfter.fill} (${v.metricsAfter.fillStatus}), ${v.metricsAfter.pages} page(s), ${v.metricsAfter.bullets} bullets, unsupported claims ${v.metricsAfter.blocking.length}, ATS ${v.metricsAfter.ats}.`);
  }
  L.push("");
}

// 6. Letters
if (R.letters && Object.keys(R.letters).length) {
  L.push("## 6. Cover letters (each writer's letter, reviewed by both critics)", "");
  table(["letter / critic", "score", "words", "pages", "checks passed", "unsupported claims", "recommendations", "time (s)"], Object.entries(R.letters as Record<string, M | null>).map(([k, v]) => [k, v?.score, v?.words, v?.pages?.count, v ? `${v.checksPassed}/${v.checks}` : null, v?.factual?.blocking, v?.recommendations, v ? Math.round(v.usage.ms / 1000) : null]));
}

// 7. Sol High
if (R.solHigh && Object.keys(R.solHigh).length) {
  L.push("## 7. Selective Sol High review", "");
  table(["document", "HM Sol high", "HM Sol medium", "recommendations high / medium", "time high / medium (s)", "input tokens high"], Object.entries(R.solHigh as Record<string, M | null>).map(([k, v]) => {
    const med = rv[k.replace(" by sol-high", " by sol")];
    return [k, v?.hiring, med?.hiring, `${v?.recommendations ?? "—"} / ${med?.recommendations ?? "—"}`, `${v ? Math.round(v.ms / 1000) : "—"} / ${med ? Math.round(med.ms / 1000) : "—"}`, v?.inputTokens];
  }));
}

// 8. Cost
L.push("## 8. Tokens, latency and caching", "");
const byStep: Record<string, { n: number; inp: number; cached: number; out: number; ms: number; fail: number }> = {};
for (const e of R.log as M[]) {
  const s = (byStep[e.step] ??= { n: 0, inp: 0, cached: 0, out: 0, ms: 0, fail: 0 });
  s.n++; s.ms += e.ms; if (!e.ok) s.fail++;
  for (const u of e.usage ?? []) { s.inp += u.inputTokens ?? 0; s.cached += u.cachedInputTokens ?? 0; s.out += u.outputTokens ?? 0; }
}
table(["step", "runs", "failures", "input tokens", "cached input", "cache share", "output tokens", "mean wall time (s)"], Object.entries(byStep).map(([k, s]) => [k, s.n, s.fail, s.inp, s.cached, `${Math.round((s.cached / Math.max(1, s.inp)) * 100)}%`, s.out, Math.round(s.ms / s.n / 1000)]));
const failures = (R.log as M[]).filter((e) => !e.ok);
if (failures.length) { L.push("Failures:", ...failures.map((f) => `- ${f.step} ${f.key}: ${f.error}`), ""); }

L.push("## Files", "", "- `results.json`: all metrics and the call log (no personal data; synthetic fixtures).", "- `raw/`: every generation, review, judgement and letter as returned (after schema validation).", "- `blind/<posting>-A|B|C.txt`: the documents as the judges saw them; `blind/key.json`: the decoding key.", "- `pdf/`: rendered PDFs of every document (Jake's template), including `*-applied.pdf` after the apply loop.", "- `utilization-templates.json`: measured vs estimated fill for every template.", "");
if (existsSync(path.join(dir, "notes.md"))) L.push(readFileSync(path.join(dir, "notes.md"), "utf8"));
writeFileSync(path.join(dir, "summary.md"), L.join("\n"));
console.log(`wrote ${path.join(dir, "summary.md")} (${readdirSync(path.join(dir, "raw/review")).length} reviews)`);
