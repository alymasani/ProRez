/**
 * Affirm arm C offline lab: 0 model calls. Uses the persisted arm C interpretation and candidate bank of a run directory.
 *
 *   trace <run dir>                 Trace target accomplishments through retrieval, writing, validation, scoring, packages,
 *                                   search and the final document (writes <run>/lab/trace.json, prints a summary).
 *   variant <run dir> <preset>      Re-composes arm C from the SAME bank (no writer call) under a policy preset and writes
 *                                   <run>/lab/<name>/{resume.pdf,resume.md,content.json,diagnostics.json,selection.json}.
 *
 * Databases: LOCAL prorez_affirm only (read). Never connects to production.
 */
import "dotenv/config";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { writeAtomic } from "../lib/benchmark/m16j";
import { compactOf } from "../lib/composition/bank";
import { buildCostModel, entryPackages } from "../lib/composition/compose";
import { evidenceUnits, retrieve } from "../lib/composition/evidence";
import { runComposition } from "../lib/composition/pipeline";
import { capAiQuality, heuristicQuality } from "../lib/composition/quality";
import { buildMatrix } from "../lib/composition/requirements";
import { DEFAULT_POLICY, objective, POLICY_V2, scoreCandidates, type ScoringPolicy } from "../lib/composition/scoring";
import type { CandidateBank, QualityDimension } from "../lib/composition/types";
import { postingText, type AtsContext } from "../lib/intelligence/ats-context";
import { interpretJob } from "../lib/intelligence/job";
import { renderAndMeasure } from "../lib/intelligence/pipeline";
import { loadProfileRows } from "../lib/profile/load";
import { applyProjection, projectStructured } from "../lib/profile/projection";
import { resumeText, type ResumeContent } from "../lib/studio/content";
import { defaultFormat, toFormat } from "../lib/studio/format";
import { loadEvidence, type Evidence } from "../lib/studio/master";
import { createChromiumRenderer, inlineFonts, type PdfRenderer } from "../lib/studio/pdf";
import type { JobContext } from "../lib/studio/proposals";
import { blocksToHtml, documentTitle, resumeBlocks } from "../lib/studio/render";
import { jobHash } from "../lib/studio/service";

const [MODE, RUN, NAME] = process.argv.slice(2);
const die = (m: string): never => { console.error(`REFUSED: ${m}`); process.exit(3); };
if (!["trace", "variant"].includes(MODE ?? "") || !RUN || !existsSync(path.join(RUN, "arms", "C", "ats-context.json"))) die("usage: affirm-lab.ts trace|variant <run dir with arms/C> [name]");
const URL = process.env.AFFIRM_DATABASE_URL ?? "postgresql://prorez@127.0.0.1:5433/prorez_affirm";
if (!/@(127\.0\.0\.1|localhost):\d+\/prorez_affirm$/.test(URL)) die("AFFIRM_DATABASE_URL must be the local prorez_affirm scratch database.");
const OWNER = "00000000-0000-0000-0000-000000000001";
const NOW = new Date("2026-12-06T00:00:00Z");
const PRIV = "docs/m16/m16j/private/affirm";
const layout = defaultFormat("classic");

function loadJob(): JobContext {
  const j = JSON.parse(readFileSync(`${PRIV}/job.json`, "utf8"));
  const description = j.description ?? j.summary ?? "";
  const hash = jobHash({ title: j.title, company: j.company, description, responsibilities: j.responsibilities, qualifications: j.qualifications });
  return { id: j.id, title: j.title, company: j.company, description, responsibilities: j.responsibilities, qualifications: j.qualifications, postingUrl: j.posting_url ?? null, hash, locations: "" };
}
async function evidenceC(): Promise<Evidence> {
  process.env.PROREZ_INTEL_EVIDENCE = "legacy";
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: URL }) });
  try { const B = await loadEvidence(db, OWNER); const p = projectStructured(await loadProfileRows(db, OWNER)); return p.items.length ? applyProjection(B, p) : B; } finally { await db.$disconnect(); }
}
const json = <T>(f: string): T => JSON.parse(readFileSync(f, "utf8")) as T;
function persisted() {
  const dir = path.join(RUN, "arms", "C");
  const bankFile = readdirSync(dir).find((f) => f.startsWith("bank-"));
  if (!bankFile) die("no persisted bank in arms/C");
  const bank = json<{ key: string; bank: CandidateBank }>(path.join(dir, bankFile!)).bank;
  const ctx = json<AtsContext>(path.join(dir, "ats-context.json"));
  const diag = json<{ selected: { candidateIds: string[] }; retrieval: { trace: { id: string; decision: string; reasons: string[]; relevance: number; quality: number; utility: number; requirements: string[] }[] } }>(path.join(dir, "diagnostics.json"));
  const journal = readdirSync(path.join(RUN, "responses")).map((f) => json<{ step: string; raw: string | null }>(path.join(RUN, "responses", f))).find((e) => e.step === "C:writer" && e.raw);
  const raw = journal ? (JSON.parse(journal.raw!) as { candidates: { text: string; ratings: Record<string, { rating: number; why: string }> }[] }).candidates : [];
  return { bank, ctx, diag, raw };
}

/** Accomplishments the owner named, found by content (never by id) in the owner's evidence. */
const TARGETS: { name: string; entry?: RegExp; text?: RegExp }[] = [
  { name: "ATCO memory + runtime optimization", text: /600\s*MB|2[–-]3\s*GB/i },
  { name: "ATCO historical lifecycle reconstruction", text: /lifecycle|version histor/i },
  { name: "SOAR million-point static-fire visualization", text: /static[- ]fire|million/i },
  { name: "SOAR metadata-driven retrieval / chunk loading", text: /chunk|metadata/i },
  { name: "SOAR adaptive-resolution averaging", text: /resolution|averag/i },
  { name: "SOAR UKF / apogee predictor", text: /kalman|ukf|apogee/i },
  { name: "WeSave backend", entry: /wesave/i },
  { name: "Alternative Agency experience", entry: /alternative agency/i },
];

async function trace() {
  const ev = await evidenceC(); const job = loadJob(); const { bank, ctx, diag, raw } = persisted();
  const matrix = buildMatrix({ interp: interpretJob(job), context: ctx, evidence: ev, now: NOW, postingText: postingText(job) });
  const units = evidenceUnits(ev);
  const retrieval = retrieve({ units, matrix, context: ctx, pageLimit: 1 });
  const scored = scoreCandidates(bank.candidates, matrix, POLICY_V2); // the policy run 2 used
  const final = new Set(diag.selected.candidateIds);
  const cm = buildCostModel({ evidence: ev, matrix, layout, pages: 1, candidates: bank.candidates, fillMax: 0.97 });
  const pkgOf = new Map<string, Set<string>>();
  for (const entryId of new Set(bank.candidates.map((c) => c.experienceId))) {
    if (!cm.sectionOf.has(entryId)) continue;
    const own = [...scored.values()].filter((s) => s.c.experienceId === entryId);
    const { packages } = entryPackages({ entryId, section: cm.sectionOf.get(entryId)!, candidates: own, cm, byId: scored, preference: "automatic", floor: POLICY_V2.utilityFloor });
    pkgOf.set(entryId, new Set(packages.flatMap((p) => p.candidateIds)));
  }
  const finalObj = (ids: string[]) => objective({ candidateIds: ids, discoverableText: "" }, scored, matrix, POLICY_V2).F;
  const F0 = finalObj([...final]);
  const reqText = new Map(matrix.requirements.map((r) => [r.id, `${r.id} w${r.importance} ${r.description.slice(0, 70)}`]));
  const out = TARGETS.map((t) => {
    const us = units.filter((u) => (t.text ? t.text.test(u.text) : false) || (t.entry ? t.entry.test(`${u.entryTitle} ${u.organization ?? ""}`) : false));
    return { target: t.name, units: us.map((u) => {
      const tr = retrieval.trace.find((x) => x.id === u.id);
      const cands = bank.candidates.filter((c) => c.sourceEvidenceIds.includes(u.id)).map((c) => {
        const s = scored.get(c.id)!;
        const heur = heuristicQuality(c.text, { entryKind: u.entryKind, technologies: u.entryTechnologies }).ratings;
        const ai = raw.find((r) => r.text.replace(/\.$/, "") === c.text)?.ratings;
        // Counterfactual: swap this candidate in for the selected candidates sharing its sources (objective only; height shown separately).
        const sharing = [...final].filter((id) => scored.get(id)!.c.sourceEvidenceIds.some((x) => c.sourceEvidenceIds.includes(x)));
        const swapped = [...[...final].filter((id) => !sharing.includes(id)), c.id];
        return {
          id: c.id, origin: c.provenance.origin, variant: c.variant, chars: c.text.length, lines: cm.lines.get(c.id), text: c.text,
          preserved: c.preservedFactIds.map((f) => f.split("#")[1]), omitted: c.omittedFactIds.map((f) => f.split("#")[1]),
          matches: c.requirementMatches.map((m) => `${m.requirementId}:${m.relationship}:${m.credit}`),
          ratings: { ai: ai ? Object.fromEntries(Object.entries(ai).map(([k, v]) => [k, v.rating])) : null, heuristic: heur, used: c.intrinsicQuality.ratings, basis: c.intrinsicQuality.basis },
          Q: s.Q, R: Math.round(s.R * 1000) / 1000, U: Math.round(s.U * 1000) / 1000,
          inPackages: pkgOf.get(c.experienceId)?.has(c.id) ?? false, selected: final.has(c.id),
          swapIn: final.has(c.id) ? null : { replaces: sharing, dF: Math.round((finalObj(swapped) - F0) * 1000) / 1000, dLines: (cm.lines.get(c.id) ?? 0) - sharing.reduce((n, id) => n + (cm.lines.get(id) ?? 0), 0) },
        };
      });
      const rejected = bank.rejected.filter((r) => r.sources.includes(u.id)).map((r) => ({ text: r.text, reasons: r.reasons }));
      return { unit: u.id, entry: `${u.entryTitle} / ${u.organization ?? ""}`, kind: u.entryKind, text: u.text, eligible: u.eligible, ineligibleReason: u.ineligibleReason, structured: !!(u as { structured?: unknown }).structured,
        retrieval: tr ? { decision: tr.decision, reasons: tr.reasons, relevance: tr.relevance, quality: tr.quality, utility: tr.utility, requirements: tr.requirements.map((r) => reqText.get(r) ?? r) } : "not considered",
        candidates: cands, rejected };
    }) };
  });
  writeAtomic(path.join(RUN, "lab", "trace.json"), JSON.stringify({ F0, requirements: matrix.requirements.map((r) => reqText.get(r.id)), finalIds: [...final], out }, null, 1));
  for (const t of out) {
    console.log(`\n## ${t.target}`);
    for (const u of t.units) {
      const r = typeof u.retrieval === "string" ? u.retrieval : `${u.retrieval.decision} (${u.retrieval.reasons.join("; ")}) rel=${u.retrieval.relevance} q=${u.retrieval.quality} util=${u.retrieval.utility} req=[${u.retrieval.requirements.map((x) => x.split(" ")[0]).join(",")}]`;
      console.log(`- unit ${u.unit.slice(0, 8)} [${u.kind}${u.structured ? ", structured" : ""}] "${u.text.slice(0, 90)}" eligible=${u.eligible}${u.ineligibleReason ? ` (${u.ineligibleReason})` : ""}\n  retrieval: ${r}`);
      for (const c of u.candidates) console.log(`  * ${c.id} ${c.origin}/${c.variant} ${c.chars}ch ${c.lines}L Q=${c.Q} R=${c.R} U=${c.U} pkg=${c.inPackages} sel=${c.selected} matches=[${c.matches.join(" ")}] omitted=[${c.omitted.join(",")}] ai=${JSON.stringify(c.ratings.ai)} heur=${JSON.stringify(c.ratings.heuristic)} used=${JSON.stringify(c.ratings.used)}${c.swapIn ? ` swapIn dF=${c.swapIn.dF} dLines=${c.swapIn.dLines}` : ""}\n    "${c.text.slice(0, 140)}"`);
      for (const x of u.rejected) console.log(`  x rejected "${x.text.slice(0, 80)}": ${x.reasons.join("; ").slice(0, 200)}`);
    }
  }
}

async function renderPdf(content: ResumeContent, renderer: PdfRenderer): Promise<Uint8Array> {
  const f = toFormat(layout);
  return renderer.render(blocksToHtml(resumeBlocks(content, { technologies: f.technologies }), { title: documentTitle(content.header.name, "resume", "Affirm"), kind: "resume", format: f, fonts: await inlineFonts(f.template) }));
}
/** Cumulative presets. "baseline" = run 2 exactly (persisted quality, v2 policy). requalify = quality re-derived with today's heuristic. */
const PRESETS: Record<string, { policy: ScoringPolicy; requalify: boolean }> = {
  baseline: { policy: POLICY_V2, requalify: false },
  "v1-heuristic": { policy: POLICY_V2, requalify: true },
  "v2-preserve": { policy: { ...POLICY_V2, preservation: DEFAULT_POLICY.preservation, version: "lab-v2" }, requalify: true },
  "v3-professional": { policy: { ...POLICY_V2, preservation: DEFAULT_POLICY.preservation, professionalCredit: DEFAULT_POLICY.professionalCredit, version: "lab-v3" }, requalify: true },
  "v4-skills": { policy: DEFAULT_POLICY, requalify: true },
};
/** What assembleBank would compute today for the same drafts: heuristic proxy, then the model's persisted ratings capped by it. */
function requalify(bank: CandidateBank, ev: Evidence, raw: { text: string; ratings: Record<string, { rating: number; why: string }> }[]): CandidateBank {
  const units = new Map(evidenceUnits(ev).map((u) => [u.id, u]));
  const ai = new Map(raw.map((r) => [r.text.trim().replace(/\.$/, ""), r.ratings]));
  // Derived compacts are deterministic: keep one only if today's compactOf still produces it from the master sentence.
  const master = new Map(bank.candidates.filter((c) => c.provenance.origin === "master").map((c) => [c.accomplishmentGroupId, c.text]));
  const kept = bank.candidates.filter((c) => c.provenance.origin !== "derived" || compactOf(master.get(c.accomplishmentGroupId) ?? "") === c.text);
  return { ...bank, candidates: kept.map((c) => {
    const u = units.get(c.sourceEvidenceIds[0]);
    if (!u) return c;
    const proxy = heuristicQuality(c.text, { entryKind: u.entryKind, technologies: u.entryTechnologies });
    const r = c.provenance.origin === "ai" ? ai.get(c.text) : undefined;
    return { ...c, intrinsicQuality: r ? capAiQuality(proxy, r as Partial<Record<QualityDimension, { rating: number; why: string }>>) : proxy };
  }) };
}

async function variant() {
  const preset = PRESETS[NAME ?? ""];
  if (!preset) die(`variant needs a preset: ${Object.keys(PRESETS).join(", ")}`);
  const ev = await evidenceC(); const job = loadJob(); const p0 = persisted(); const ctx = p0.ctx;
  const bank = preset.requalify ? requalify(p0.bank, ev, p0.raw) : p0.bank;
  const shared = await createChromiumRenderer(); const renderer = async (): Promise<PdfRenderer> => ({ render: (h) => shared.render(h), measure: (h) => shared.measure!(h), close: async () => undefined });
  try {
    // The persisted bank is served from the store, so the writer is never called (a provider that throws proves it).
    const bankStore = { get: async () => bank, put: async () => undefined };
    const provider = { name: "codex" as const, model: "none", generate: async () => { throw new Error("lab: a model call was attempted"); } };
    const w = await runComposition({ evidence: ev, job, layout, pageLimit: 1, atsContext: ctx, bankSource: "ai", repair: false, policy: preset.policy, provider, providerMeta: { provider: "codex", model: "gpt-6.2-sol", effort: "medium" }, renderer, bankStore, now: NOW });
    if (!w.ok) die(`composition failed: ${w.error}`);
    if (!w.ok) return;
    const dir = path.join(RUN, "lab", NAME!);
    const rr = await renderAndMeasure(w.content, layout, shared, job.company).catch(() => null);
    const chosen = new Set(w.diagnostics.selected.candidateIds);
    writeAtomic(path.join(dir, "content.json"), JSON.stringify(w.content, null, 1));
    writeAtomic(path.join(dir, "diagnostics.json"), JSON.stringify(w.diagnostics, null, 1));
    writeAtomic(path.join(dir, "resume.md"), resumeText(w.content));
    writeAtomic(path.join(dir, "resume.pdf"), await renderPdf(w.content, shared));
    writeAtomic(path.join(dir, "selection.json"), JSON.stringify({ selected: w.bank.candidates.filter((c) => chosen.has(c.id)).map((c) => ({ id: c.id, origin: c.provenance.origin, text: c.text })), objective: w.diagnostics.objective, pages: rr?.pages ?? null, fill: rr?.layout?.lastPageUtilization ?? null, guardBlocking: w.blockingIssues.length, usages: w.usages.length }, null, 1));
    console.log(JSON.stringify({ dir, pages: rr?.pages, fill: rr?.layout?.lastPageUtilization, blocking: w.blockingIssues.length, calls: w.usages.length, status: w.diagnostics.status.primary, F: w.diagnostics.objective.F }));
  } finally { await shared.close(); }
}

(MODE === "trace" ? trace() : variant()).catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
