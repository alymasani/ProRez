/**
 * Direct-generation experiment (M17 architecture question): arm C = ONE complete-résumé call by GPT-6.2 Sol Medium on the
 * enriched M16 evidence, through the existing M14B pathway (`runFreshGeneration`). No ATS interpretation call, no candidate
 * bank, no self-rating, no scoring or search. Code keeps: provenance and alias validation, fact guard, rendering, a
 * deterministic fit (drop the model's lowest-priority bullet, never rewrite), journaling and budget enforcement.
 *
 *   plan    <run2 dir>            0 calls. The exact request, its size, budget and plan hash → docs/m17/AFFIRM_PLAN_DIRECT.{md,json}.
 *   run     <run2 dir>            LIVE: exactly one call (step C:direct). Refuses unless PROREZ_DIRECT_APPROVED = plan hash.
 *   replay  <run2 dir> <out dir>  0 calls. Rebuilds C from its journal.
 *   report  <run2 dir> <out dir>  0 calls. Raw model output (pre-assembly, pre-fit), blind packets (A, B lean, C re-rendered with one
 *                                 template under random labels; key kept outside the packet folder), per-document selection,
 *                                 omissions, skills and fact-guard findings, and the cost/latency table.
 *   compare <run2 dir> <out dir>  0 calls. A (M14B stored), B (corrected M15/M16 lean and full replays) and C: PDFs, text, metrics.
 *
 * Same job, evidence (arm C of run 2, hash-checked), template and page limit as B. Repair, corrective passes, retries and
 * fallback are off: a second call needs a separate approval. Databases: LOCAL prorez_affirm only (read).
 */
import "dotenv/config";
import { createHash, randomInt } from "node:crypto";
import { execSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { codexInputTokens, FIXED, guardedStep, journaledStep, recordingProvider, requestHash, ResponseJournal, RunLedger, sha256, writeAtomic } from "../lib/benchmark/m16j";
import { evidenceUnits } from "../lib/composition/evidence";
import { atsCompatibility } from "../lib/intelligence/ats-engine";
import { intelConfigFromEnv, modelFor, pageFillFromEnv, type ModelChoice } from "../lib/intelligence/config";
import { freshResumeOutputSchema, runFreshGeneration, type FreshResumeOutput } from "../lib/intelligence/fresh-generation";
import { independentEvidencePack } from "../lib/intelligence/evidence";
import { interpretJob } from "../lib/intelligence/job";
import { defaultMakeProvider, renderAndMeasure } from "../lib/intelligence/pipeline";
import { loadProfileRows } from "../lib/profile/load";
import { applyProjection, projectStructured } from "../lib/profile/projection";
import { skillMentions } from "../lib/recommend/engine";
import { contentHash, resumeText, type ResumeContent } from "../lib/studio/content";
import { blocking, guardResume } from "../lib/studio/facts";
import { defaultFormat, toFormat } from "../lib/studio/format";
import { loadEvidence, type Evidence } from "../lib/studio/master";
import { createChromiumRenderer, inlineFonts, type PdfRenderer } from "../lib/studio/pdf";
import type { JobContext } from "../lib/studio/proposals";
import type { StudioProvider } from "../lib/studio/providers";
import { blocksToHtml, documentTitle, resumeBlocks } from "../lib/studio/render";
import { jobHash } from "../lib/studio/service";

const [MODE, RUN2, OUT] = process.argv.slice(2);
const die = (m: string): never => { console.error(`REFUSED: ${m}`); process.exit(3); };
if (!["plan", "run", "replay", "compare", "report"].includes(MODE ?? "") || !RUN2 || !existsSync(path.join(RUN2, "manifest.json"))) die("usage: affirm-direct.ts plan|run <run2 dir> | replay|compare <run2 dir> <out dir>");
if ((MODE === "replay" || MODE === "compare" || MODE === "report") && (!OUT || !existsSync(path.join(OUT, "manifest.json")))) die(`${MODE} needs the direct run directory`);
const URL = process.env.AFFIRM_DATABASE_URL ?? "postgresql://prorez@127.0.0.1:5433/prorez_affirm";
if (!/@(127\.0\.0\.1|localhost):\d+\/prorez_affirm$/.test(URL)) die("AFFIRM_DATABASE_URL must be the local prorez_affirm scratch database.");
const OWNER = "00000000-0000-0000-0000-000000000001";
const PRIV = "docs/m16/m16j/private/affirm";
const LEAN = "lean/2026-12-07T06-45-38-338Z";
const layout = defaultFormat("classic"); // same template as arm B (affirm-lean.ts)
const ID = { provider: FIXED.provider, model: FIXED.model, effort: FIXED.effort };
const STEP = "C:direct";
/** Proposed budget (awaits owner approval): one attempt; ceilings leave headroom over the measured request. */
const CEILINGS = { providerAttempts: 1, inputTokens: 30_000, outputTokens: 10_000 } as const;
/** Output reserve: A (M14B, same model) produced 4,072 incl. 1,053 reasoning on a smaller pack; allow for more evidence. */
const OUTPUT_RESERVE = 7_000;
/** The experiment's switches: whole eligible record, no code-ranked plan, no ATS context, no model correction passes. */
const DIRECT = { allEvidence: true, plan: false, relevanceLabels: false } as const;
const FILL = { ...pageFillFromEnv({}), maxCorrectivePasses: 0 };
const json = <T>(f: string): T => JSON.parse(readFileSync(f, "utf8")) as T;

function loadJob(file = `${PRIV}/job.json`): JobContext {
  const j = json<Record<string, any>>(file); // eslint-disable-line @typescript-eslint/no-explicit-any
  const description = j.description ?? j.summary ?? "";
  const hash = jobHash({ title: j.title, company: j.company, description, responsibilities: j.responsibilities, qualifications: j.qualifications });
  return { id: j.id, title: j.title, company: j.company, description, responsibilities: j.responsibilities, qualifications: j.qualifications, postingUrl: j.posting_url ?? null, hash,
    locations: (j.locations ?? []).map((l: { city?: string; province?: string; arrangement?: string }) => [l.city, l.province, l.arrangement].filter(Boolean).join(" ")).join("; ") };
}
async function inputs() {
  process.env.PROREZ_INTEL_EVIDENCE = "legacy";
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: URL }) });
  let C: Evidence;
  try { const B = await loadEvidence(db, OWNER); const p = projectStructured(await loadProfileRows(db, OWNER)); C = p.items.length ? applyProjection(B, p) : B; } finally { await db.$disconnect(); }
  const job = loadJob();
  const man = json<{ compatibility: { job: string; evidence: { C: string } } }>(path.join(RUN2, "manifest.json"));
  const checks: string[] = [];
  if (job.hash !== man.compatibility.job) checks.push(`job hash ${job.hash} differs from run 2`);
  if (contentHash(C) !== man.compatibility.evidence.C) checks.push("evidence C differs from run 2");
  return { job, C, E: sameEligibility(C), checks };
}
/**
 * Same factual-eligibility policy as arm B: only accomplishments M15 treats as eligible (verified, not archived, entry not
 * "to confirm", not a Project Builder draft). Education, certifications and training are kept as records. The model then
 * sees every eligible fact and decides alone; nothing is ranked or capped.
 */
function sameEligibility(C: Evidence): Evidence {
  const ok = new Set(evidenceUnits(C).filter((u) => u.eligible).map((u) => u.id));
  const RECORD = ["education", "certification", "training"];
  const experiences = C.experiences
    .map((x) => (RECORD.includes(x.kind) ? x : { ...x, accomplishments: x.accomplishments.filter((a) => ok.has(a.id)) }))
    .filter((x) => RECORD.includes(x.kind) || x.accomplishments.length);
  return { ...C, experiences };
}
function choice(): ModelChoice {
  const c = modelFor("professional", intelConfigFromEnv(), "generate");
  return { ...c, provider: "codex", model: FIXED.model, effort: FIXED.effort, label: `${FIXED.model} (${FIXED.effort})` };
}
function implFingerprint() {
  const files = ["lib/intelligence/fresh-generation.ts", "lib/intelligence/evidence.ts", "lib/intelligence/eligibility.ts", "lib/intelligence/prompts.ts", "lib/studio/facts.ts", "lib/studio/skills/resume-writer/SKILL.md", "scripts/affirm-direct.ts"];
  const per = Object.fromEntries(files.map((f) => [f, createHash("sha256").update(readFileSync(f, "utf8").split("\r").join("")).digest("hex").slice(0, 16)]));
  let gitHead = "unknown"; try { gitHead = execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim(); } catch { /* not a checkout */ }
  return { fingerprint: sha256(JSON.stringify(per)).slice(0, 16), files: per, gitHead };
}

/** The exact request a variant would send (0 calls). */
async function capture(i: Awaited<ReturnType<typeof inputs>>, direct: typeof DIRECT | undefined) {
  let got: { system: string; prompt: string } | null = null;
  const rec = recordingProvider((r) => { got = r; });
  await runFreshGeneration({ evidence: i.E, job: i.job, mode: "professional", choice: choice(), makeProvider: () => rec, template: layout, pageLimit: 1, renderer: null, fill: FILL, atsContext: null, direct });
  if (!got) die("no request was produced");
  const r = got! as { system: string; prompt: string };
  const chars = r.system.length + r.prompt.length;
  return { ...r, chars, est: codexInputTokens(chars), hash: requestHash({ system: r.system, prompt: r.prompt, schema: freshResumeOutputSchema }, ID), units: (r.prompt.match(/^\s*A\d+\b/gm) ?? []).length };
}
const planHashOf = (i: Awaited<ReturnType<typeof inputs>>, req: { hash: string }) =>
  sha256(JSON.stringify({ step: STEP, request: req.hash, ceilings: CEILINGS, reserve: OUTPUT_RESERVE, direct: DIRECT, fill: FILL, impl: implFingerprint().fingerprint, evidence: contentHash(i.C), eligible: contentHash(i.E), job: i.job.hash })).slice(0, 16);

async function plan() {
  const i = await inputs();
  const m14b = await capture(i, undefined), direct = await capture(i, DIRECT);
  if (direct.est > CEILINGS.inputTokens) i.checks.push(`estimated input ${direct.est} exceeds ${CEILINGS.inputTokens}`);
  if (direct.est + OUTPUT_RESERVE > CEILINGS.inputTokens + CEILINGS.outputTokens) i.checks.push("reserve exceeds ceilings");
  const hash = planHashOf(i, direct), impl = implFingerprint();
  const n = (x: number) => x.toLocaleString("en-US");
  const L = [
    "# Direct-generation experiment (arm C): plan (prepared; NOT run)", "",
    `**Plan hash:** \`${hash}\` · implementation \`${impl.fingerprint}\` on HEAD \`${impl.gitHead}\` plus uncommitted changes`, "",
    i.checks.length ? `**CHECKS FAILED:** ${i.checks.join("; ")}` : "Checks: pass.", "",
    "| Item | Value |", "|---|---|",
    `| Pathway | existing M14B \`runFreshGeneration\` (one complete-document call), unchanged except two benchmark switches |`,
    `| Job | ${i.job.title} at ${i.job.company} (\`${i.job.hash.slice(0, 8)}\`), full posting in the prompt |`,
    `| Evidence | arm C (M16 structured projection), \`${contentHash(i.C).slice(0, 12)}\`, same as B, restricted to B's eligibility policy: ${evidenceUnits(i.E).filter((u) => u.eligible && u.entryKind !== "education").length} eligible accomplishments in ${i.E.experiences.filter((x) => !["education", "certification", "training"].includes(x.kind)).length} entries (B retrieved 40 of the same 41) |`,
    `| Switches | whole eligible record (no 7-project / 55-accomplishment cap); no code-ranked evidence plan or relevance labels; no ATS interpretation call |`,
    `| Request | ${n(direct.chars)} chars, est. ${n(direct.est)} input tokens (M14B defaults on the same evidence: ${n(m14b.chars)} chars, est. ${n(m14b.est)}) |`,
    `| Model | ${FIXED.provider} ${FIXED.model} ${FIXED.effort}; 1 attempt; repair, corrective passes, retries, fallback off |`,
    `| Ceilings | ${CEILINGS.providerAttempts} attempt, ${n(CEILINGS.inputTokens)} input, ${n(CEILINGS.outputTokens)} output incl. reasoning (reserve ${n(OUTPUT_RESERVE)}) |`,
    `| After the call (code only) | alias and source validation, fact guard, render, deterministic fit (drop the model's lowest-priority bullet if over one page) |`,
    `| Template / page | ${layout.template} / 1 page (same as B) |`,
    `| Request hash | \`${direct.hash.slice(0, 16)}\` |`, "",
  ];
  writeAtomic("docs/m17/AFFIRM_PLAN_DIRECT.md", L.join("\n"));
  writeAtomic("docs/m17/AFFIRM_PLAN_DIRECT.json", JSON.stringify({ hash, checks: i.checks, request: { hash: direct.hash, chars: direct.chars, est: direct.est }, m14bDefaults: { chars: m14b.chars, est: m14b.est }, ceilings: CEILINGS, reserve: OUTPUT_RESERVE, direct: DIRECT, fill: FILL, impl }, null, 1));
  console.log(L.join("\n"));
}

async function renderPdf(content: ResumeContent, renderer: PdfRenderer, company = "Affirm"): Promise<Uint8Array> {
  const f = toFormat(layout);
  return renderer.render(blocksToHtml(resumeBlocks(content, { technologies: f.technologies }), { title: documentTitle(content.header.name, "resume", company), kind: "resume", format: f, fonts: await inlineFonts(f.template) }));
}
/** Deterministic fit: while over one page, drop the last bullet of the last displayed entry (the model's lowest priority). */
async function fit(content: ResumeContent, renderer: PdfRenderer, company: string) {
  const dropped: string[] = [];
  let c = content;
  for (let k = 0; k < 8; k++) {
    const r = await renderAndMeasure(c, layout, renderer, company);
    if (r.pages <= 1) return { content: c, dropped, pages: r.pages };
    const entries = c.entries.filter((e) => e.section !== "education" && e.bullets.length);
    const last = entries[entries.length - 1];
    if (!last) break;
    dropped.push(last.bullets[last.bullets.length - 1].text);
    c = { ...c, entries: c.entries.map((e) => (e === last ? { ...e, bullets: e.bullets.slice(0, -1) } : e)).filter((e) => e.section === "education" || e.bullets.length) };
  }
  return { content: c, dropped, pages: (await renderAndMeasure(c, layout, renderer, company)).pages };
}

async function build(offline: boolean) {
  if (!offline) {
    if (!process.env.PROREZ_DIRECT_APPROVED) die("PROREZ_DIRECT_APPROVED is not set.");
    if (process.env.OPENAI_API_KEY) die("OPENAI_API_KEY is set: paid API billing must not be reachable.");
    if ((process.env.PROREZ_STUDIO_FALLBACK ?? "") !== "none") die("PROREZ_STUDIO_FALLBACK must be 'none'.");
  }
  const i = await inputs();
  if (i.checks.length) die(`checks failed: ${i.checks.join("; ")}`);
  const req = await capture(i, DIRECT);
  const hash = planHashOf(i, req);
  if (!offline && process.env.PROREZ_DIRECT_APPROVED !== hash) die(`approval does not match the current plan (${hash}).`);
  const dir = offline ? OUT! : `${RUN2}/direct/${new Date().toISOString().replace(/[:.]/g, "-")}`;
  if (!offline) writeAtomic(`${dir}/manifest.json`, JSON.stringify({ planHash: hash, implementation: implFingerprint(), run2: RUN2, model: ID, ceilings: CEILINGS, reserve: OUTPUT_RESERVE, step: STEP, request: req.hash, direct: DIRECT, fill: FILL, evidence: contentHash(i.C), job: i.job.hash, startedAt: new Date().toISOString() }, null, 1));
  const ledger = new RunLedger({ plan: [{ id: STEP, arm: "C", kind: "generate", attempts: 1, note: "direct generation", reserve: { input: req.est, output: OUTPUT_RESERVE } }], ceilings: CEILINGS });
  const replays: string[] = [];
  const live: StudioProvider | null = offline ? null : guardedStep(defaultMakeProvider()(choice()), ledger, STEP);
  const provider = journaledStep(live, new ResponseJournal(`${dir}/responses`), STEP, ID, (e) => replays.push(`${STEP}@${e.receivedAt}`));
  const shared = await createChromiumRenderer();
  const renderer = async (): Promise<PdfRenderer> => ({ render: (h) => shared.render(h), measure: (h) => shared.measure!(h), close: async () => undefined });
  try {
    const t0 = Date.now();
    const r = await runFreshGeneration({ evidence: i.E, job: i.job, mode: "professional", choice: choice(), makeProvider: () => provider, template: layout, pageLimit: 1, renderer, fill: FILL, atsContext: null, direct: DIRECT });
    const ms = Date.now() - t0;
    writeAtomic(`${dir}/attempts.json`, JSON.stringify({ planHash: hash, attempts: ledger.attempts, replays }, null, 1));
    if (!r.ok) { writeAtomic(`${dir}/arms/C/error.json`, JSON.stringify(r, null, 1)); console.log("C FAILED:", r.error); return; }
    const f = await fit(r.content, shared, i.job.company);
    const d = `${dir}/arms/C`;
    writeAtomic(`${d}/content.json`, JSON.stringify(f.content, null, 1));
    writeAtomic(`${d}/resume.md`, resumeText(f.content));
    writeAtomic(`${d}/resume.pdf`, await renderPdf(f.content, shared));
    writeAtomic(`${d}/result.json`, JSON.stringify({ ms, usage: r.usage, pages: r.pages, fit: { dropped: f.dropped, pages: f.pages }, strategy: r.strategy, gaps: r.gaps, dropped: r.dropped, warnings: r.warnings, repairs: r.repairs, correction: r.correction, evidence: r.evidence, blocking: blocking(guardResume(f.content, i.E)) }, null, 1));
    console.log(JSON.stringify({ dir, sent: ledger.sent, call: ledger.attempts[0] ?? null, replays, pages: f.pages, fitDropped: f.dropped.length, blocking: blocking(guardResume(f.content, i.E)).length }, null, 1));
  } finally { await shared.close(); }
}

// ------------------------------------------------------------------------------------------------------------------------------
// Compare (0 calls)
// ------------------------------------------------------------------------------------------------------------------------------
const MARKERS: [string, RegExp][] = [
  ["ATCO memory 2–3 GB → 600 MB", /600 MB/], ["ATCO runtime ~2 min → 15 s", /15 s(?:ec)?/i], ["ATCO Power Apps in 3 weeks", /3 weeks|three weeks/i],
  ["SOAR UKF", /Kalman|UKF/i], ["SOAR apogee", /apogee/i], ["SOAR static-fire / million-point", /static-fire|million/i], ["SOAR adaptive averaging", /averag|adaptive/i], ["SOAR chunk / metadata retrieval", /chunk|metadata/i],
  ["SOAR Flask load-cell backend", /Flask[^.]*load-cell|load-cell[^.]*Flask/i], ["Fridge tests", /unit and integration tests|test plan/i], ["WeSave backend", /WeSave|Salt Edge|Prophet/i],
];
async function metrics(content: ResumeContent, ev: Evidence, job: JobContext, renderer: PdfRenderer) {
  const rr = await renderAndMeasure(content, layout, renderer, job.company).catch(() => null);
  const bullets = content.entries.filter((e) => e.section !== "education").flatMap((e) => e.bullets.map((b) => b.text));
  const text = resumeText(content);
  const per = (f: (t: string) => number) => (bullets.length ? Math.round((bullets.reduce((s, t) => s + f(t), 0) / bullets.length) * 100) / 100 : 0);
  return {
    pages: rr?.pages ?? null, fill: rr?.layout ? Math.round(rr.layout.lastPageUtilization * 1000) / 1000 : null,
    entries: content.entries.filter((e) => e.section !== "education").map((e) => `${e.title.slice(0, 28)}:${e.bullets.length}`),
    bullets: bullets.length, avgWords: per((t) => t.split(/\s+/).length), techPerBullet: per((t) => new Set(skillMentions(t).map((m: { skillId: string }) => m.skillId)).size), numbersPerBullet: per((t) => t.match(/\d[\d,.]*/g)?.length ?? 0),
    skills: content.skills.flatMap((g) => g.items), blocking: blocking(guardResume(content, ev)).map((x) => `${x.kind}: ${x.text.slice(0, 60)}`),
    ats: atsCompatibility({ content, documentHash: contentHash(content), job, evidence: ev, file: null }).score,
    markers: MARKERS.filter(([, re]) => re.test(text)).map(([n]) => n),
  };
}
async function compare() {
  const i = await inputs();
  const out = path.join(OUT!, "comparison");
  mkdirSync(out, { recursive: true });
  const L = path.join(RUN2, LEAN);
  const docs: [string, string, string | null][] = [
    ["A M14B stored", `${PRIV}/arm-A-content.json`, `${PRIV}/rehearsal/A.pdf`],
    ["B lean corrected", `${L}/rematch/matching-skills/lean/content.json`, `${L}/rematch/matching-skills/lean/resume.pdf`],
    ["B full corrected", `${L}/rematch/matching-skills/full-ref/content.json`, `${L}/rematch/matching-skills/full-ref/resume.pdf`],
    ["C direct", `${OUT}/arms/C/content.json`, `${OUT}/arms/C/resume.pdf`],
  ];
  const shared = await createChromiumRenderer();
  const res: Record<string, unknown> = {};
  try {
    for (const [name, file, pdf] of docs) {
      if (!existsSync(file)) { console.log("missing", name); continue; }
      const c = json<ResumeContent>(file);
      res[name] = await metrics(c, i.C, i.job, shared);
      const slug = name.replace(/[^\w.-]+/g, "_");
      if (pdf && existsSync(pdf)) copyFileSync(pdf, path.join(out, `${slug}.pdf`));
      writeAtomic(path.join(out, `${slug}.md`), resumeText(c));
    }
  } finally { await shared.close(); }
  const cost = {
    "A M14B stored": { calls: "1 generate (+ contextual ATS interpretation, cached)", note: "arm-A-runs.json: 17,467 in / 4,072 out / 64 s" },
    "B lean corrected": { calls: "ATS interpretation 18,492 in / 4,591 out / 88 s + lean writer 17,160 in / 3,997 out / 79 s", total: { calls: 2, input: 35_652, output: 8_588, seconds: 167 } },
    "B full corrected": { calls: "ATS interpretation 18,492 / 4,591 / 88 s + full writer 17,330 / 9,289 / 182 s", total: { calls: 2, input: 35_822, output: 13_880, seconds: 270 } },
    "C direct": existsSync(`${OUT}/arms/C/result.json`) ? json<{ usage: unknown; ms: number }>(`${OUT}/arms/C/result.json`) : null,
  };
  writeAtomic(path.join(out, "comparison.json"), JSON.stringify({ documents: res, cost }, null, 1));
  console.log(JSON.stringify({ documents: res, cost }, null, 1));
}

// ------------------------------------------------------------------------------------------------------------------------------
// Report (0 calls): raw output, blind packets, selection and findings
// ------------------------------------------------------------------------------------------------------------------------------
async function report() {
  const i = await inputs();
  const out = path.join(OUT!, "report");
  const L = path.join(RUN2, LEAN);
  // 1. Raw model output exactly as journaled, and a readable rendering of it (aliases resolved; before assembly and fit).
  const entry = new ResponseJournal(`${OUT}/responses`).entries().find((e) => e.step === STEP && e.ok && e.raw);
  if (!entry) die("no journaled direct response");
  const raw = JSON.parse(entry!.raw!) as FreshResumeOutput;
  writeAtomic(`${out}/raw-output.json`, JSON.stringify(raw, null, 1));
  const jt = [i.job.title, i.job.description, ...i.job.responsibilities, ...i.job.qualifications].join("\n");
  const pack = independentEvidencePack(i.E, interpretJob(i.job), jt, { pageLimit: 1, maxProjects: 1_000, maxAccomplishments: 10_000, relevanceLabels: false });
  const exp = new Map(i.E.experiences.map((x) => [x.id, x]));
  const accText = new Map(i.C.experiences.flatMap((x) => x.accomplishments.map((a) => [a.id, { text: a.text, entry: x.role || x.title }] as const)));
  const alias = (a: string) => pack.aliases.toId.get(a.trim().toUpperCase()) ?? null;
  const rawMd = [
    "# Raw direct-generation output (as returned by the model; before deterministic assembly and layout fit)", "",
    `Journal: \`${path.basename(OUT!)}/responses\` request \`${entry!.requestHash.slice(0, 12)}\`, received ${entry!.receivedAt}.`, "",
    `Section order: ${raw.sectionOrder.join(", ")}`, `Summary: ${raw.summary.include ? raw.summary.text : "(omitted by the model)"}`, "",
    ...raw.entries.flatMap((e) => { const x = exp.get(alias(e.entry) ?? ""); return [`## ${e.entry} ${x ? `${x.role || x.title}${x.organization ? ` / ${x.organization}` : ""}` : "(unknown alias)"}`, `Technologies: ${e.technologies.join(", ")}`, `Reason: ${e.reason}`, ...e.bullets.map((b) => `- ${b.text}  [${b.sources.join(", ")}]`), ""]; }),
    "## Skills", ...raw.skills.map((g) => `- ${g.group}: ${g.items.join(", ")}`), "", `## Awards`, raw.awards.length ? raw.awards.map((a) => `- ${a}`).join("\n") : "(none)", "",
    "## Strategy", "```json", JSON.stringify(raw.strategy, null, 1), "```", "", "## Gaps", "```json", JSON.stringify(raw.gaps, null, 1), "```",
  ].join("\n");
  writeAtomic(`${out}/raw-output.md`, rawMd);
  const final = json<ResumeContent>(`${OUT}/arms/C/content.json`);
  const res = json<{ fit: { dropped: string[] } }>(`${OUT}/arms/C/result.json`);
  const rawBullets = raw.entries.reduce((n, e) => n + e.bullets.length, 0), finalBullets = final.entries.filter((e) => e.section !== "education").reduce((n, e) => n + e.bullets.length, 0);

  // 2. Per-document selection, omissions, skills, fact guard.
  const eligible = evidenceUnits(i.E).filter((u) => u.eligible && u.entryKind !== "education");
  const docs: [string, string][] = [["A", `${PRIV}/arm-A-content.json`], ["B-lean", `${L}/rematch/matching-skills/lean/content.json`], ["B-full-reference", `${L}/rematch/matching-skills/full-ref/content.json`], ["C", `${OUT}/arms/C/content.json`]];
  const detail: Record<string, unknown> = {};
  for (const [n, f] of docs) {
    const c = json<ResumeContent>(f);
    const cited = new Set(c.entries.flatMap((e) => e.bullets.flatMap((b) => b.sourceIds)));
    detail[n] = {
      entries: c.entries.filter((e) => e.section !== "education").map((e) => ({ section: e.section, title: `${e.title}${e.organization ? ` / ${e.organization}` : ""}`, bullets: e.bullets.length, technologies: e.technologies })),
      citedAccomplishments: [...cited].map((id) => accText.get(id) ? `${accText.get(id)!.entry}: ${accText.get(id)!.text.slice(0, 110)}` : `(not in the current record) ${id}`),
      omittedEligible: eligible.filter((u) => !cited.has(u.id)).map((u) => `${u.entryTitle}: ${u.text.slice(0, 110)}`),
      skills: c.skills.map((g) => `${g.group}: ${g.items.join(", ")}`),
      awards: c.awards ?? [],
      factGuard: guardResume(c, i.C).map((g) => ({ severity: g.severity, kind: g.kind, location: g.location, text: g.text.slice(0, 100), message: g.message })),
    };
  }
  writeAtomic(`${out}/selection-and-findings.json`, JSON.stringify(detail, null, 1));

  // 3. Blind packets: three documents, one template, random labels. The key is written outside blind/.
  const arms: [string, string][] = [["A (M14B stored)", docs[0][1]], ["B (corrected M15/M16 lean)", docs[1][1]], ["C (direct Sol, M16)", docs[3][1]]];
  const order = [...arms]; for (let k = order.length - 1; k > 0; k--) { const j = randomInt(k + 1); [order[k], order[j]] = [order[j], order[k]]; }
  const shared = await createChromiumRenderer();
  const key: Record<string, string> = {};
  try {
    for (const [k, [name, f]] of order.entries()) {
      const label = `Resume-${"XYZ"[k]}`;
      const c = json<ResumeContent>(f);
      writeAtomic(`${out}/blind/${label}.pdf`, await renderPdf(c, shared));
      writeAtomic(`${out}/blind/${label}.txt`, resumeText(c));
      key[label] = name;
    }
  } finally { await shared.close(); }
  writeAtomic(`${out}/blind-key.json`, JSON.stringify({ note: "Open only after the blind review.", key }, null, 1));
  writeAtomic(`${out}/blind/README.md`, ["# Blind review packet", "", "Three one-page résumés for the same Affirm posting (Software Engineer I, Backend), rendered with the same template from their stored content. Labels are random.", "", "For each, judge: job-specific relevance, engineering credibility, accomplishment selection, technical specificity, writing quality, skills, factual accuracy against your record, and page use. Rank X, Y and Z before opening `../blind-key.json`."].join("\n"));

  // 4. Cost, latency and fit record.
  const att = json<{ attempts: { inputTokens: number; outputTokens: number; reasoningTokens: number; latencyMs: number }[] }>(`${OUT}/attempts.json`).attempts[0];
  const cr = json<{ ms: number }>(`${OUT}/arms/C/result.json`);
  const cost = {
    A: { calls: [{ step: "generate (M14B tailor_resume)", input: 17_467, output: 4_072, reasoning: 1_053, seconds: 64.1 }, { step: "ATS alignment (separate task)", input: 19_874, output: 5_182, reasoning: 904, seconds: 88.9 }], note: "arm-A-runs.json; the contextual interpretation key was reused from an earlier call not recorded there" },
    B: { calls: [{ step: "ATS context interpretation (run 2, reused)", input: 18_492, output: 4_591, seconds: 88.4 }, { step: "lean writer", input: 17_160, output: 3_997, reasoning: 188, seconds: 78.9 }], postCall: "composition (bank, scoring, search, layout, render) ≈ 7.3 s" },
    C: { calls: [{ step: "direct generation", input: att.inputTokens, output: att.outputTokens, reasoning: att.reasoningTokens, seconds: Math.round(att.latencyMs / 100) / 10 }], postCall: `assembly, validation, fact guard and measured render ≈ ${Math.round((cr.ms - att.latencyMs) / 100) / 10} s; deterministic fit removed ${res.fit.dropped.length} bullet(s)` },
  };
  const fitRecord = { rawBullets, finalBullets, fitRemoved: res.fit.dropped, assemblyDifference: rawBullets - finalBullets - res.fit.dropped.length };
  writeAtomic(`${out}/cost-and-fit.json`, JSON.stringify({ cost, fit: fitRecord, evidenceExposure: { C: `${eligible.length} eligible accomplishments (all sent)`, B: "40 of the same 41 retrieved for the writer; excluded by the retrieval bound: 'Unit tests with JUnit and Hamcrest' (utility 0)", A: "legacy evidence, job-ranked pack (7 projects / 55 accomplishments), plus entries now excluded as 'to confirm'" } }, null, 1));
  console.log(JSON.stringify({ out, fit: fitRecord, blind: Object.keys(key) }, null, 1));
}

(MODE === "plan" ? plan() : MODE === "run" ? build(false) : MODE === "replay" ? build(true) : MODE === "report" ? report() : compare()).catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
