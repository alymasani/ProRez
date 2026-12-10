/**
 * Qualification numerical benchmark (M17 closure). 0 model calls, 0 network, local scratch databases only.
 *
 *   node node_modules/tsx/dist/cli.mjs scripts/qualification-bench.ts
 *
 * Inputs (all saved; nothing is regenerated):
 *   - master snapshot: local `prorez_affirm` (structured projection + expanded eligibility, the cross-role snapshot)
 *   - interpretations: the saved ATS responses s1_ats / s1b_ats (Affirm), acc_embedded_ats (GDMSI), acc_mldata_ats
 *     (Rivian–VW), replayed through runAtsContext with a replay provider; the live GDMSI interpretation from
 *     `prorez_studio_acc` (its validated context row)
 *   - documents: the nine cross-role résumés and the live Studio v1/v2
 * Writes docs/m16/m16j/private/affirm/qualification-bench/<stamp>/{bench.json,summary.md} (git-ignored).
 */
import "dotenv/config";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { replayProvider } from "../lib/benchmark/critique-compare";
import { ResponseJournal } from "../lib/benchmark/m16j";
import { checkExpectation, describeExpectation, kendallTau, TRANSFORMS, type TransformContext } from "../lib/benchmark/qualification-bench";
import { contextKey, runAtsContext, type AtsContext } from "../lib/intelligence/ats-context";
import { FIXED } from "../lib/benchmark/m16j";
import { intelConfigFromEnv, modelFor, QUALIFICATION_RUBRIC_V2_1, QUALIFICATION_RUBRIC_V3, type ModelChoice, type QualRubric } from "../lib/intelligence/config";
import { qualificationCoverage, recordDocument, type QualificationCoverage } from "../lib/intelligence/coverage";
import { applyEligibility } from "../lib/intelligence/eligibility";
import { loadProfileRows } from "../lib/profile/load";
import { applyProjection, projectStructured } from "../lib/profile/projection";
import { contentHash, type ResumeContent } from "../lib/studio/content";
import { loadEvidence, type Evidence } from "../lib/studio/master";
import type { JobContext } from "../lib/studio/proposals";
import { jobHash } from "../lib/studio/service";

const PRIV = "docs/m16/m16j/private/affirm";
const CROSS = `${PRIV}/cross/2026-12-09T08-44-32-166Z`;
const CRIT = { s1: `${PRIV}/critique/2026-12-09T20-54-50-709Z`, s1b: `${PRIV}/critique/2026-12-09T22-12-10-292Z`, acc: `${PRIV}/critique/2026-12-10T05-08-41-122Z` };
const LIVE = `${PRIV}/studio/live/deliverables`;
const NOW = new Date("2026-12-09T00:00:00Z");
const OWNER = "00000000-0000-0000-0000-000000000001";
const DB = (name: string) => `postgresql://prorez@127.0.0.1:5433/${name}`;
const json = <T>(f: string): T => JSON.parse(readFileSync(f, "utf8")) as T;
const die = (m: string): never => { console.error(m); process.exit(1); };

/** The candidate rubric under evaluation (the final values are chosen from the sensitivity analysis below). */
/** The shipped rubric (was the "qualification-v3-candidate" during selection; identical values). */
export const CANDIDATE: QualRubric = QUALIFICATION_RUBRIC_V3;
const RUBRIC_ARG = process.env.QB_RUBRIC ? (JSON.parse(readFileSync(process.env.QB_RUBRIC, "utf8")) as QualRubric) : null;

function loadJob(file: string): JobContext {
  const j = json<Record<string, any>>(file); // eslint-disable-line @typescript-eslint/no-explicit-any
  const description = j.description ?? j.summary ?? "";
  const hash = jobHash({ title: j.title, company: j.company, description, responsibilities: j.responsibilities, qualifications: j.qualifications });
  return { id: j.id, title: j.title, company: j.company, description, responsibilities: j.responsibilities, qualifications: j.qualifications, postingUrl: j.posting_url ?? null, hash, locations: "" };
}
function choice(): ModelChoice {
  const c = modelFor("professional", intelConfigFromEnv(), "hiringReview");
  return { ...c, provider: "codex", model: FIXED.model, effort: FIXED.effort, label: `${FIXED.model} (${FIXED.effort})` };
}
async function evidenceOf(db: string): Promise<Evidence> {
  process.env.PROREZ_INTEL_EVIDENCE = "legacy"; process.env.PROREZ_INTEL_ELIGIBILITY = "legacy";
  const p = new PrismaClient({ adapter: new PrismaPg({ connectionString: DB(db) }) });
  try { const B = await loadEvidence(p, OWNER); const pr = projectStructured(await loadProfileRows(p, OWNER)); return applyEligibility(pr.items.length ? applyProjection(B, pr) : B, "expanded").evidence; } finally { await p.$disconnect(); }
}
async function replayed(dir: string, step: string, job: JobContext, evidence: Evidence): Promise<AtsContext> {
  const raw = new ResponseJournal(path.join(dir, "responses")).entries().find((e) => e.step === step && e.ok && e.raw)?.raw ?? die(`no saved ${step} in ${dir}`);
  const r = await runAtsContext({ provider: replayProvider({ [step]: raw }, () => step, []), choice: choice(), userId: OWNER, evidence, job, now: NOW, ats: "v2" });
  return r.ok ? r.context : die(`replay ${step}: ${r.error}`);
}

type Doc = { key: string; posting: "affirm" | "embedded" | "mldata"; label: string; content: ResumeContent; evidence: Evidence; context: AtsContext; job: JobContext; hm: number | null; savedQualification: number | null };
const recordTextOf = (e: Evidence) => [...e.experiences.flatMap((x) => [x.title, x.role ?? "", x.description, x.technologies.join(", "), ...x.accomplishments.filter((a) => !a.archived).map((a) => a.text)]), ...e.skills.map((k) => k.name)].join("\n");

function score(d: Pick<Doc, "content" | "evidence" | "context" | "job">, rubric: QualRubric) {
  const t0 = performance.now();
  const { report, coverage } = qualificationCoverage({ content: d.content, documentHash: contentHash(d.content), job: d.job, evidence: d.evidence, file: null }, d.context, rubric);
  return { ms: performance.now() - t0, report, coverage: coverage as QualificationCoverage };
}
const overall = (q: number | null, hm: number | null) => (q === null || hm === null ? null : Math.round(0.4 * q + 0.6 * hm));

async function main() {
  const evidence = await evidenceOf("prorez_affirm");
  const cross = json<{ eligible: string }>(path.join(CROSS, "manifest.json"));
  const checks: string[] = [];
  if (contentHash(evidence) !== cross.eligible) checks.push(`eligible evidence ${contentHash(evidence).slice(0, 12)} ≠ cross-role ${cross.eligible.slice(0, 12)}`);
  const jobs = { affirm: loadJob(`${PRIV}/postings/affirm.json`), embedded: loadJob(`${PRIV}/postings/embedded.json`), mldata: loadJob(`${PRIV}/postings/mldata.json`) };
  const ctx = {
    affirm: await replayed(CRIT.s1b, "s1b_ats", jobs.affirm, evidence),
    affirm_s1: await replayed(CRIT.s1, "s1_ats", jobs.affirm, evidence),
    embedded: await replayed(CRIT.acc, "acc_embedded_ats", jobs.embedded, evidence),
    mldata: await replayed(CRIT.acc, "acc_mldata_ats", jobs.mldata, evidence),
  };
  for (const [k, c] of Object.entries(ctx)) if (c.key !== contextKey(c.interpretationKey, evidence.hash)) checks.push(`${k}: context key does not match the evidence`);

  // Live GDMSI: its own evidence (scratch clone with the static-fire reconciliation) and validated interpretation row.
  const liveEvidence = await evidenceOf("prorez_studio_acc");
  const c = new pg.Client({ connectionString: DB("prorez_studio_acc") }); await c.connect();
  const liveCtx = (await c.query(`SELECT result FROM document_checks WHERE provider LIKE 'intel:ats-context:%' ORDER BY created_at DESC LIMIT 1`)).rows[0]?.result as AtsContext ?? die("no live ATS context");
  const liveJobRow = (await c.query(`SELECT j.title, j.company, j.description, j.responsibilities, j.qualifications FROM job_postings j WHERE j.dedupe_key ILIKE '%gdmsi%' OR j.company ILIKE '%General Dynamics%' LIMIT 1`)).rows[0];
  const reviews = (await c.query(`SELECT artifact_id, (result->'hiring'->>'score')::int hm FROM document_checks WHERE provider LIKE 'intel:review:%'`)).rows as { artifact_id: string; hm: number }[];
  await c.end();
  if (liveCtx.key !== contextKey(liveCtx.interpretationKey, liveEvidence.hash)) checks.push("live: context key does not match the live evidence");
  const liveJob: JobContext = liveJobRow ? { ...jobs.embedded, ...liveJobRow, hash: jobHash(liveJobRow) } : jobs.embedded;
  const summary = json<{ v1: { id: string }; v2: { id: string } }>(`${LIVE}/summary.json`);
  const hmOf = (id: string) => reviews.find((r) => r.artifact_id === id)?.hm ?? null;

  const saved = (f: string) => { try { return json<{ after: { qualification: { score: number } } }>(f).after.qualification.score; } catch { return null; } };
  const hmSaved = (f: string) => { try { return json<{ result: { hiring: { score: number } } }>(f).result.hiring.score; } catch { return null; } };
  const LABEL = { v1: "Direct V1", v2: "Direct V2.1", lean: "M15 Lean" } as const;
  const docs: Doc[] = [];
  for (const p of ["affirm", "embedded", "mldata"] as const) for (const v of ["v1", "v2", "lean"] as const) {
    const hm = p === "affirm" && v === "v2" ? hmSaved(`${CRIT.s1b}/separate.json`) : v === "lean" && p !== "affirm" ? hmSaved(`${CRIT.acc}/separate-${p}_lean.json`) : null;
    const sq = p === "affirm" && v === "v2" ? saved(`${CRIT.s1b}/replay-qualification.json`) : v === "lean" && p !== "affirm" ? saved(`${CRIT.acc}/replay-qualification-${p}_lean.json`) : null;
    docs.push({ key: `${p}_${v}`, posting: p, label: `${p} ${LABEL[v]}`, content: json<ResumeContent>(`${CROSS}/${p}/${v}/content.json`), evidence, context: ctx[p], job: jobs[p], hm, savedQualification: sq });
  }
  for (const v of ["v1", "v2"] as const) docs.push({ key: `live_${v}`, posting: "embedded", label: `GDMSI live Studio ${v}`, content: json<ResumeContent>(`${LIVE}/${v}.json`), evidence: liveEvidence, context: liveCtx, job: liveJob, hm: hmOf(summary[v].id), savedQualification: v === "v1" ? 48 : 49 });

  const rubrics: QualRubric[] = [QUALIFICATION_RUBRIC_V2_1, RUBRIC_ARG ?? CANDIDATE];
  const NEW = rubrics[1];

  // 1. Benchmark table + decompositions.
  const bench = docs.map((d) => {
    const old = score(d, QUALIFICATION_RUBRIC_V2_1), nw = score(d, NEW);
    const q = nw.report.qualification;
    return {
      key: d.key, label: d.label, posting: d.posting, hm: d.hm, savedQualification: d.savedQualification,
      v21: { document: old.coverage?.document ?? null, record: old.coverage?.record ?? null, unknownShare: old.coverage?.unknownShare ?? null, headline: old.report.qualification.score },
      v3: { ...nw.coverage, units: undefined, headline: q.score },
      overall: { v21: overall(old.report.qualification.score, d.hm), v3: overall(q.score, d.hm) },
      ms: Math.round(nw.ms * 10) / 10,
      units: nw.coverage?.units ?? [],
      oldUnits: old.coverage?.units ?? [],
      requirements: (nw.report.contextual.requirements as unknown as { id: string; text: string; category: string; assessment: string; status: string; parts: unknown }[]).map((r) => ({ id: r.id, text: r.text, category: r.category, assessment: r.assessment, status: r.status, parts: r.parts })),
    };
  });

  if (process.env.QB_TRACE) {
    const [dk, rid] = process.env.QB_TRACE.split(":");
    const d = docs.find((x) => x.key === dk)!;
    const r = d.context.requirements.find((x) => x.id === rid)!;
    console.error(JSON.stringify({ text: r.text, facets: r.facets, terms: r.terms, alts: r.alternatives, matches: r.matches.map((m) => ({ ref: m.ref, level: m.level, support: m.support })) }, null, 1));
    const recDoc = recordDocument(d.evidence, d.content);
    for (const [name, content] of [["page", d.content], ["record", recDoc]] as const) {
      const rep = qualificationCoverage({ content, documentHash: "x", job: d.job, evidence: d.evidence, file: null }, d.context, NEW).report;
      const q = (rep.contextual.requirements as unknown as { id: string; units: unknown[] }[]).find((x) => x.id === rid);
      console.error(name, JSON.stringify(q?.units, null, 1));
      const ent = content.entries.find((e) => r.matches.some((m) => m.ref.id === e.experienceId || e.bullets.some((b) => b.sourceIds.includes(m.ref.id))));
      console.error(name, "entry", JSON.stringify(ent).slice(0, 900));
    }
    process.exit(0);
  }
  // 1b. Consistency: a unit's raw record credit must never be below its page credit (the page is part of the record).
  const recordBelowPage = docs.flatMap((d) => {
    const { report } = qualificationCoverage({ content: d.content, documentHash: contentHash(d.content), job: d.job, evidence: d.evidence, file: null }, d.context, NEW);
    const rec = qualificationCoverage({ content: recordDocument(d.evidence, d.content), documentHash: "record", job: d.job, evidence: d.evidence, file: null }, d.context, NEW).report;
    const recBy = new Map((rec.qualification.decomposition ?? []).map((u) => [`${u.requirementId}|${u.unit}`, u]));
    return (report.qualification.decomposition ?? []).filter((u) => (recBy.get(`${u.requirementId}|${u.unit}`)?.credit ?? 0) < u.credit)
      .map((u) => ({ doc: d.key, unit: `${u.requirementId} ${u.unit}`, page: `${u.level} ${u.credit}`, record: `${recBy.get(`${u.requirementId}|${u.unit}`)?.level ?? "—"} ${recBy.get(`${u.requirementId}|${u.unit}`)?.credit ?? 0}`, shown: u.shown.slice(0, 2) }));
  });

  // 2. Interpretation sensitivity: the same document under a second independent interpretation of the same posting.
  const interp = [
    { doc: "affirm_v2", alt: "s1 (pre-correction prompt)", v3: score({ ...docs.find((d) => d.key === "affirm_v2")!, context: ctx.affirm_s1 }, NEW).coverage },
    ...(["live_v1", "live_v2"] as const).map((k) => ({ doc: k, alt: "acc_embedded_ats (cross-role interpretation)", v3: score({ ...docs.find((d) => d.key === k)!, evidence, context: ctx.embedded, job: jobs.embedded }, NEW).coverage })),
    ...(["embedded_v1", "embedded_v2", "embedded_lean"] as const).map((k) => ({ doc: k, alt: "live interpretation", v3: score({ ...docs.find((d) => d.key === k)!, evidence: liveEvidence, context: liveCtx, job: liveJob }, NEW).coverage })),
  ].map((x) => ({ doc: x.doc, alt: x.alt, document: x.v3?.document ?? null, record: x.v3?.record ?? null, unknownShare: x.v3?.unknownShare ?? null }));

  // 3. Controlled degradation on representative documents (expectations are declared in TRANSFORMS, before scoring).
  const reps = ["affirm_v2", "embedded_v2", "mldata_v2", "live_v2", "mldata_lean", "affirm_lean"];
  const degradation = reps.flatMap((k) => {
    const d = docs.find((x) => x.key === k)!;
    const tctx: TransformContext = { evidence: d.evidence, context: d.context, recordText: recordTextOf(d.evidence) };
    const base = score(d, NEW).coverage, baseOld = score(d, QUALIFICATION_RUBRIC_V2_1).coverage;
    return TRANSFORMS.map((t) => {
      const content = t.postings && !t.postings.includes(d.posting) ? null : t.apply(d.content, tctx);
      if (!content) return { doc: k, id: t.id, name: t.name, expected: describeExpectation(t.expect), applicable: false };
      const a = score({ ...d, content }, NEW).coverage, ao = score({ ...d, content }, QUALIFICATION_RUBRIC_V2_1).coverage;
      const pass = checkExpectation(t.expect, base.document!, a.document!) && (!t.recordUnchanged || a.record === base.record);
      const moved = a.units.filter((u) => { const b = base.units.find((x) => x.requirementId === u.requirementId && x.unit === u.unit); return b && b.documentCredit !== u.documentCredit && !u.duplicateOf; })
        .map((u) => { const b = base.units.find((x) => x.requirementId === u.requirementId && x.unit === u.unit)!; return `${u.requirementId} ${u.unit.slice(0, 50)}: ${b.documentCredit}→${u.documentCredit}`; });
      return { doc: k, id: t.id, name: t.name, expected: describeExpectation(t.expect), applicable: true, base: base.document, after: a.document, record: [base.record, a.record], v21: [baseOld.document, ao.document], v21Pass: checkExpectation(t.expect, baseOld.document!, ao.document!), pass, moved: moved.slice(0, 8) };
    });
  });

  // 4. Sensitivity: one parameter at a time around the candidate; document scores and within-posting rank agreement.
  const variants: [string, QualRubric][] = [
    ["candidate", NEW],
    ...[0.3, 0.4, 0.6].map((x) => [`transferable ${x}`, { ...NEW, credit: { ...NEW.credit, transferable: x } }] as [string, QualRubric]),
    ...[0, 0.15, 0.35].map((x) => [`named ${x}`, { ...NEW, credit: { ...NEW.credit, term: x, mention_only: x } }] as [string, QualRubric]),
    ["contextual 0.75", { ...NEW, credit: { ...NEW.credit, contextual: 0.75 } }],
    ["constraint 0.75", { ...NEW, constraintCredit: 0.75 }],
    ...[2, 4].map((x) => [`mandatory ${x}`, { ...NEW, weights: { ...NEW.weights, mandatory: x } }] as [string, QualRubric]),
    ...[1, 1.5, 3].map((x) => [`skills ${x}`, { ...NEW, weights: { ...NEW.weights, skills: x } }] as [string, QualRubric]),
    ...[0, 0.5].map((x) => [`behaviour ${x}`, { ...NEW, weights: { ...NEW.weights, behaviour: x } }] as [string, QualRubric]),
    ["preferred 0.5", { ...NEW, weights: { ...NEW.weights, preferred: 0.5, behaviour: Math.min(NEW.weights.behaviour, 0.5) } }],
    ["flat weights 1", { ...NEW, weights: { mandatory: 1, skills: 1, preferred: 1, behaviour: 1 } }],
  ];
  const nine = docs.filter((d) => !d.key.startsWith("live"));
  const baseVec = nine.map((d) => score(d, NEW).coverage.document!);
  const sensitivity = variants.map(([name, r]) => {
    const vec = nine.map((d) => score(d, r).coverage.document!);
    const tau = (["affirm", "embedded", "mldata"] as const).map((p) => { const ix = nine.map((d, i) => (d.posting === p ? i : -1)).filter((i) => i >= 0); return kendallTau(ix.map((i) => baseVec[i]), ix.map((i) => vec[i])); });
    return { name, scores: Object.fromEntries(nine.map((d, i) => [d.key, vec[i]])), meanShift: Math.round((vec.reduce((s, x, i) => s + (x - baseVec[i]), 0) / vec.length) * 10) / 10, maxShift: Math.max(...vec.map((x, i) => Math.abs(x - baseVec[i]))), tauByPosting: tau };
  });

  // 5. Timing (deterministic scoring of document + record, per document).
  const timing = docs.map((d) => { const runs = Array.from({ length: 5 }, () => score(d, NEW).ms).sort((a, b) => a - b); return { doc: d.key, medianMs: Math.round(runs[2] * 10) / 10 }; });

  const out = { NOTE: "0 model calls; saved interpretations replayed; scored on structured content (file: null).", checks, rubrics, recordBelowPage, bench, interp, degradation, sensitivity, timing };
  const dir = path.join(PRIV, "qualification-bench", new Date().toISOString().replace(/[:.]/g, "-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "bench.json"), JSON.stringify(out, null, 1));
  const failed = degradation.filter((x) => x.applicable && !x.pass);
  console.log(JSON.stringify({ dir, checks, recordBelowPage, table: bench.map((b) => [b.key, b.hm, b.savedQualification, b.v21.headline, b.v3.document, b.v3.record, b.v3.unknownShare, b.v3.documentOfAssessed, b.overall.v21, b.overall.v3, b.ms]), interp, degradationFailed: failed, degradationCount: degradation.filter((x) => x.applicable).length, sensitivity: sensitivity.map((s) => [s.name, s.meanShift, s.maxShift, s.tauByPosting.map((t) => t === null ? null : Math.round(t * 100) / 100)]), timing }, null, 1));
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
