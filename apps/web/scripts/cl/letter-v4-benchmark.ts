/**
 * Reduced Cover Letter v3-versus-v4 comparison on three real postings (Affirm, GDMSI, Rivian), owner-requested 2026-12-21.
 *
 *   plan   0 model calls, 0 writes. Builds the exact v3 and v4 writer requests through the real pipeline with a capturing
 *          provider (it records the request and returns without calling anything), measures their size and prints an
 *          approval hash over all six requests plus a token budget grounded in production telemetry.
 *   run    LIVE: 6 writer calls + 6 review calls on the configured letter model (Astra medium), only when
 *          PROREZ_LETTER_V4_BENCH_APPROVED equals the plan's approval hash. One attempt per call; no retry, no fallback,
 *          no database writes (letters and reviews go to the git-ignored results folder).
 *
 *   refresh LIVE: runs the existing contextual job analysis (ensureAtsContext, 1 call per posting) and saves it where the
 *          app saves it, so v4 receives its role-fit block. Only with PROREZ_LETTER_V4_BENCH_REFRESH=1.
 *
 *   npx tsx --env-file=<env> scripts/cl/letter-v4-benchmark.ts plan|refresh|run [--only affirm] [--writers v4] [--out ../../benchmarks/cover-letter-v4/results]
 *
 * The console shows aggregates only; per-letter text stays in the results folder (private).
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getPrisma } from "../../lib/db/client";
import { intelConfigFromEnv, modelFor } from "../../lib/intelligence/config";
import { defaultMakeProvider, runLetterGeneration, runLetterReview, type MakeProvider } from "../../lib/intelligence/pipeline";
import { ensureAtsContext, letterFitFor, type IntelTaskContext } from "../../lib/intelligence/tasks";
import { letterV4Checks, LETTER_REVIEW_SYSTEM_V4 } from "../../lib/intelligence/letter-v4";
import { buildLetterV4Context, recentOpenings } from "../../lib/studio/letter-v4-context";
import { letterSettings } from "../../lib/studio/letter-settings";
import { loadEvidence } from "../../lib/studio/master";
import { toParagraphs } from "../../lib/studio/proposals";
import { letterScaffold, loadJobContext, ownedResume } from "../../lib/studio/service";
import { defaultFormat } from "../../lib/studio/format";

/** The December 12 benchmark postings. `title` picks the posting when there is no application (GDMSI: no résumé either). */
const TARGETS = [{ key: "affirm", match: "affirm", title: "" }, { key: "xsolla", match: "xsolla", title: "" }, { key: "gdmsi", match: "general dynamics|gdms", title: "embedded software" }, { key: "rivian", match: "rivian", title: "" }];
/** Production telemetry (project_ai_usage, 2026-12-21): studio_cover_letter n=10, studio_alignment n=36. */
const TELEMETRY = { writer: { in: 18_364, out: 1_179 }, review: { in: 21_246, out: 4_989 } };
const CHARS_PER_TOKEN = 3.6;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

const REVIEWER = "v4" as const;

async function main() {
  const [mode = "plan"] = process.argv.slice(2);
  const outDir = path.resolve(process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : "../../benchmarks/cover-letter-v4/results");
  const db = getPrisma();
  const owner = await db.masterResume.findFirst({ orderBy: { updatedAt: "desc" }, select: { userId: true } });
  if (!owner) throw new Error("No owner.");
  const userId = owner.userId;
  const evidence = await loadEvidence(db, userId);
  const cfg = intelConfigFromEnv();
  const quality = cfg.defaultMode;
  const writerChoice = modelFor(quality, cfg, "letterGenerate");
  const reviewChoice = modelFor(quality, cfg, "letterReview");
  const options = { tone: "conversational" as const, length: "standard" as const, instructions: "" };

  const cases: { key: string; applicationId: string | null; job: NonNullable<Awaited<ReturnType<typeof loadJobContext>>>; resume: Awaited<ReturnType<typeof ownedResume>> }[] = [];
  const writers = (process.argv.includes("--writers") ? process.argv[process.argv.indexOf("--writers") + 1].split(",") : ["v3", "v4"]).filter((w): w is "v3" | "v4" => w === "v3" || w === "v4");
  const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : null;
  for (const t of TARGETS.filter((x) => !only || x.key === only)) {
    const apps = await db.application.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, select: { id: true, jobId: true, job: { select: { company: true } } } });
    const app = apps.find((a) => new RegExp(t.match, "i").test(a.job?.company ?? ""));
    const jobId = app?.jobId ?? (t.title ? (await db.jobPosting.findMany({ where: { title: { contains: t.title, mode: "insensitive" } }, select: { id: true, company: true } })).find((j) => new RegExp(t.match, "i").test(j.company))?.id : undefined);
    if (!jobId) { console.log(`${t.key}: no application or posting found (skipped)`); continue; }
    const job = await loadJobContext(db, jobId);
    if (!job) { console.log(`${t.key}: job missing (skipped)`); continue; }
    const latest = app ? await db.resumeArtifact.findFirst({ where: { userId, applicationId: app.id }, orderBy: [{ approvedAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }], select: { id: true } }) : null;
    cases.push({ key: t.key, applicationId: app?.id ?? null, job, resume: latest ? await ownedResume(db, userId, latest.id) : null });
  }

  if (mode === "refresh") {
    if (process.env.PROREZ_LETTER_V4_BENCH_REFRESH !== "1") throw new Error("Set PROREZ_LETTER_V4_BENCH_REFRESH=1 to run the job analysis (1 model call per posting).");
    for (const c of cases) {
      const usage: unknown[] = []; const t0 = Date.now();
      const ctx = { db, userId, applicationId: c.applicationId ?? "", job: c.job, evidence, payload: {}, signal: new AbortController().signal, pseudonyms: [], record: async (u: unknown) => { usage.push(u); } } as unknown as IntelTaskContext;
      const r = await ensureAtsContext(ctx, quality, defaultMakeProvider());
      console.log(JSON.stringify({ key: c.key, context: !!r.context, called: r.called, note: r.note, ms: Date.now() - t0, usage }));
    }
    await db.$disconnect(); return;
  }

  const contexts = new Map<string, { ls: ReturnType<typeof letterSettings>; v4: ReturnType<typeof buildLetterV4Context> & { fit: string } }>();
  for (const c of cases) {
    const ls = letterSettings(evidence, c.applicationId, c.job);
    const base = buildLetterV4Context(ls, c.job, evidence, await recentOpenings(db, userId, c.applicationId ?? "").catch(() => []));
    const ctx = { db, userId, applicationId: c.applicationId ?? "", job: c.job, evidence, payload: {}, signal: new AbortController().signal, pseudonyms: [], record: async () => undefined } as IntelTaskContext;
    const fit = await letterFitFor(ctx, quality, defaultMakeProvider(), c.resume?.parsed ?? null).catch(() => "");
    contexts.set(c.key, { ls, v4: { ...base, fit } });
  }

  // Plan: the exact writer requests, captured without any model call.
  const requests: { key: string; writer: "v3" | "v4"; chars: number; hash: string; fit: boolean; personalRefs: number }[] = [];
  for (const c of cases) {
    const { ls, v4 } = contexts.get(c.key)!;
    for (const writer of writers) {
      let captured = "";
      const capture: MakeProvider = (choice) => ({ name: "capture", model: choice.model, generate: async (r: { system: string; prompt: string }) => { captured = `${r.system}\n---\n${r.prompt}`; return { ok: false, error: "plan", cancelled: false, usage: { provider: "capture", model: choice.model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "" } }; } }) as never;
      await runLetterGeneration({ evidence, job: c.job, resume: c.resume?.parsed ?? null, options, mode: quality, choice: writerChoice, makeProvider: capture, writer, voice: ls.voice, employerNotes: ls.employerNotes, companyDisplay: ls.display, ...(writer === "v4" ? { v4 } : {}) });
      requests.push({ key: c.key, writer, chars: captured.length, hash: sha(captured), fit: writer === "v4" && !!v4.fit, personalRefs: writer === "v4" ? v4.selectedRefs.length : 0 });
    }
  }
  const approval = sha(requests.map((r) => r.hash).join("|")).slice(0, 16);
  const tag = `${only ? `-${only}` : ""}${writers.length === 1 ? `-${writers[0]}` : ""}`;
  const tok = (chars: number) => Math.round(chars / CHARS_PER_TOKEN);
  const writerIn = requests.reduce((a, r) => a + tok(r.chars), 0);
  const plan = {
    only, generatedAt: new Date().toISOString(), modelCalls: 0, quality, writerModel: writerChoice.label, reviewModel: reviewChoice.label,
    cases: cases.map((c) => c.key), missing: TARGETS.filter((t) => !cases.some((c) => c.key === t.key)).map((t) => t.key),
    requests: requests.map((r) => ({ ...r, estInputTokens: tok(r.chars) })),
    budget: {
      calls: { writer: requests.length, review: requests.length, total: requests.length * 2 },
      writer: { inputTokens: writerIn, outputTokens: requests.length * TELEMETRY.writer.out },
      review: { inputTokens: requests.length * TELEMETRY.review.in, outputTokens: requests.length * TELEMETRY.review.out, basis: "production telemetry average (review requests depend on the generated letter)" },
    },
    approval,
  };
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, `plan-${plan.generatedAt.slice(0, 10)}${tag}.json`), JSON.stringify(plan, null, 2));
  console.log(JSON.stringify({ ...plan, requests: plan.requests.map(({ hash: _hash, ...r }) => (void _hash, r)) }, null, 2));
  if (mode !== "run") { console.log(`PLAN ONLY (0 model calls). To run: PROREZ_LETTER_V4_BENCH_APPROVED=${approval}`); await db.$disconnect(); return; }

  if (process.env.PROREZ_LETTER_V4_BENCH_APPROVED !== approval) throw new Error(`Not approved: set PROREZ_LETTER_V4_BENCH_APPROVED=${approval} (the plan hash changes when any request changes).`);
  const make = defaultMakeProvider();
  // Every letter is judged by one reviewer, whoever wrote it; scores compare only between equal rubric hashes.
  const rubric = sha(LETTER_REVIEW_SYSTEM_V4).slice(0, 12);
  const results: unknown[] = [];
  for (const c of cases) {
    const { ls, v4 } = contexts.get(c.key)!;
    for (const writer of writers) {
      const t0 = Date.now();
      const g = await runLetterGeneration({ evidence, job: c.job, resume: c.resume?.parsed ?? null, options, mode: quality, choice: writerChoice, makeProvider: make, writer, voice: ls.voice, employerNotes: ls.employerNotes, companyDisplay: ls.display, ...(writer === "v4" ? { v4 } : {}) });
      if (!g.ok) { results.push({ key: c.key, writer, error: g.error }); continue; }
      const { paragraphs } = toParagraphs(g.value.paragraphs, g.aliases);
      const content = letterScaffold(evidence, c.job, options, paragraphs, new Date(), { displayName: ls.display, basis: { resumeVersionId: c.resume?.id ?? null, resumeContentHash: null } });
      const plan4 = (g.value as { plan?: unknown }).plan ?? null;
      const rv = await runLetterReview({ letter: { id: `bench-${c.key}-${writer}`, version: 1, content }, resume: c.resume ? { id: c.resume.id, content: c.resume.parsed } : null, evidence, job: c.job, mode: quality, choice: reviewChoice, makeProvider: make, template: defaultFormat(), renderer: null, review: REVIEWER, voice: ls.voice, guard: { ...ls.guard, motivations: [...(ls.guard.motivations ?? []), ...v4.motivations] }, v4: { ...v4, plan: plan4 as never } });
      results.push({ key: c.key, writer, reviewer: REVIEWER, rubric, ms: Date.now() - t0, writerUsage: g.usage, plan: plan4, letter: content.paragraphs.map((p) => p.text), sources: content.paragraphs.map((p) => p.sourceIds), findings: writer === "v4" ? letterV4Checks(content, { jobDescription: c.job.description, sources: v4.sources ?? [], plan: plan4 as never, allowedRefs: v4.allowedRefs }) : [], review: rv.ok ? { scores: rv.result.review, tests: rv.result.tests, words: rv.result.words, pages: rv.result.pages, usage: rv.result.usage } : { error: rv.error } });
    }
  }
  writeFileSync(path.join(outDir, `run-${new Date().toISOString().slice(0, 19).replace(/:/g, "")}${tag}.json`), JSON.stringify({ approval, results }, null, 2));
  console.log(`RUN complete: ${results.length} letters; results in ${outDir} (private).`);
  await db.$disconnect();
}

void main().catch((e) => { console.error(e); process.exit(1); });
