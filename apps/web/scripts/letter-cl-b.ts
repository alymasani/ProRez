/**
 * Cover Letter Studio CL-B: improved writer (letter-generate-v2 + cover-letter-writer-v2, full eligible evidence, voice
 * profile, display names) compared with the preserved CL-A baseline, plus an independent letter-review-v2 critique of all
 * six letters with the same reviewer and the same frozen evidence.
 *
 *   verify-a  0 calls, 0 writes. Recomputes the three CL-A writer requests and checks they still equal the approved hashes.
 *   replay    0 calls. CL-A letters through the old and new deterministic validators + cross-letter style checks →
 *             docs/cl/LETTER_VALIDATION_REPLAY.{md,json}.
 *   plan      0 calls. CL-B plan → docs/cl/LETTER_CLB_PLAN.{md,json}: 3 exact generation hashes, 3 exact critique hashes
 *             (CL-A letters), 3 dynamic critique contracts (CL-B letters, whose inputs do not exist yet).
 *   run       LIVE, only with PROREZ_LETTER_CLB_APPROVED=<approval hash>. One attempt per call, no retry or fallback.
 *
 * CL-A inputs come from `prorez_affirm` (untouched). CL-B inputs come from `prorez_cl_b` (letter-cl-b-evidence.ts: the
 * owner-confirmed ATCO/ParaGuardian reconciliation). Because the evidence differs, CL-B vs CL-A is a SYSTEM comparison.
 * No reference judgement or architecture label is ever sent to a model; the critique sees letters under neutral ids.
 */
import "dotenv/config";
import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { cappedStep } from "../lib/benchmark/cross-role";
import { codexInputTokens, FIXED, guardedStep, journaledStep, requestHash, ResponseJournal, RunLedger, sha256, writeAtomic } from "../lib/benchmark/m16j";
import { intelConfigFromEnv, LETTER_VERSIONS, modelFor, type ModelChoice } from "../lib/intelligence/config";
import { applyEligibility } from "../lib/intelligence/eligibility";
import { letterStyleChecks, type OtherLetter } from "../lib/intelligence/letter-style";
import { defaultMakeProvider, renderAndMeasure, runLetterGeneration, runLetterReview } from "../lib/intelligence/pipeline";
import { LETTER_REVIEW_SYSTEM_V2 } from "../lib/intelligence/prompts";
import { loadProfileRows } from "../lib/profile/load";
import { applyProjection, projectStructured } from "../lib/profile/projection";
import { contentHash, wordCount, type LetterContent, type ResumeContent } from "../lib/studio/content";
import { guardLetter, type GuardIssue } from "../lib/studio/facts";
import { defaultFormat, toFormat } from "../lib/studio/format";
import { letterSettings, withDisplayName } from "../lib/studio/letter-settings";
import { loadEvidence, type Evidence } from "../lib/studio/master";
import { createChromiumRenderer, inlineFonts, type PdfRenderer } from "../lib/studio/pdf";
import { toParagraphs, type JobContext, type LetterOptions } from "../lib/studio/proposals";
import type { GenerateRequest, GenerateResult, StudioProvider } from "../lib/studio/providers";
import { blocksToHtml, documentTitle, letterBlocks } from "../lib/studio/render";
import { jobHash, letterScaffold } from "../lib/studio/service";

const LOCAL = "postgresql://prorez@127.0.0.1:5433";
const OWNER = "00000000-0000-0000-0000-000000000001";
const PRIV = "docs/m16/m16j/private/affirm";
const CROSS = `${PRIV}/cross/2026-12-09T08-44-32-166Z`;
const CLA_RUN = `${PRIV}/letters/2026-12-10T21-43-50-924Z`;
const OUT = `${PRIV}/letters-clb`;
const ID = { provider: FIXED.provider, model: FIXED.model, effort: FIXED.effort };
const OPTIONS = { tone: "formal", length: "standard", instructions: "" } satisfies LetterOptions;
const TODAY = new Date("2026-12-10T12:00:00Z");
/** Fixed evaluation time for evidence recency ordering, so requests are reproducible. */
const NOW = new Date("2026-12-10T12:00:00Z");
const DOCS = {
  affirm: { posting: `${PRIV}/postings/affirm.json`, resume: `${CROSS}/affirm/v2/content.json`, display: null },
  embedded: { posting: `${PRIV}/postings/embedded.json`, resume: `${CROSS}/embedded/v2/content.json`, display: "General Dynamics Mission Systems–Canada" },
  mldata: { posting: `${PRIV}/postings/mldata.json`, resume: `${CROSS}/mldata/v2/content.json`, display: "Rivian and Volkswagen Group Technologies" },
} as const;
type Key = keyof typeof DOCS;
const KEYS = Object.keys(DOCS) as Key[];
/** Neutral ids for the critique (no architecture identity reaches the reviewer or the results until unblinded). */
const BLIND: Record<string, string> = { "A:affirm": "L1", "B:affirm": "L2", "A:embedded": "L4", "B:embedded": "L3", "A:mldata": "L5", "B:mldata": "L6" };
const CAP = { gen: { input: 32_000, output: 10_000 }, review: { input: 34_000, output: 10_000 } } as const;
const RESERVE = { gen: 6_000, review: 5_000 } as const;
const CALIBRATION = 0.89;
const json = <T>(f: string): T => JSON.parse(readFileSync(f, "utf8")) as T;
const n = (x: number) => x.toLocaleString("en-US");
function die(msg: string): never { console.error(`letter-cl-b: ${msg}`); process.exit(1); }

function loadJob(file: string): JobContext {
  const j = json<Record<string, any>>(file); // eslint-disable-line @typescript-eslint/no-explicit-any
  const description = j.description ?? j.summary ?? "";
  const hash = jobHash({ title: j.title, company: j.company, description, responsibilities: j.responsibilities, qualifications: j.qualifications });
  return { id: j.id, title: j.title, company: j.company, description, responsibilities: j.responsibilities, qualifications: j.qualifications, postingUrl: j.posting_url ?? null, hash,
    locations: (j.locations ?? []).map((l: { city?: string; province?: string; arrangement?: string }) => [l.city, l.province, l.arrangement].filter(Boolean).join(" ")).join("; ") };
}
function choice(): ModelChoice {
  const c = modelFor("professional", intelConfigFromEnv(), "letterGenerate");
  return { ...c, provider: "codex", model: FIXED.model, effort: FIXED.effort, label: `${FIXED.model} (${FIXED.effort})` };
}

async function evidenceFrom(db: string): Promise<{ C: Evidence; evidence: Evidence }> {
  process.env.PROREZ_INTEL_EVIDENCE = "legacy";
  process.env.PROREZ_INTEL_ELIGIBILITY = "legacy";
  const p = new PrismaClient({ adapter: new PrismaPg({ connectionString: `${LOCAL}/${db}` }) });
  try {
    const B = await loadEvidence(p, OWNER); const s = projectStructured(await loadProfileRows(p, OWNER));
    const C = s.items.length ? applyProjection(B, s) : B;
    return { C, evidence: applyEligibility(C, "expanded").evidence };
  } finally { await p.$disconnect(); }
}
const docs = () => Object.fromEntries(KEYS.map((k) => [k, { job: loadJob(DOCS[k].posting), resume: json<ResumeContent>(DOCS[k].resume) }])) as Record<Key, { job: JobContext; resume: ResumeContent }>;
/** The frozen letter preferences for CL-B: the scratch owner's stored preferences plus the two display names. */
function frozenPrefs(ev: Evidence): Record<string, unknown> {
  let prefs = { ...(ev.letterPreferences as Record<string, unknown>) };
  for (const k of KEYS) if (DOCS[k].display) prefs = withDisplayName(prefs, loadJob(DOCS[k].posting).company, DOCS[k].display);
  return prefs;
}

function sink(onReq: (r: GenerateRequest<unknown>) => void): StudioProvider {
  return { name: "codex", model: FIXED.model, async generate<T>(r: GenerateRequest<T>): Promise<GenerateResult<T>> {
    onReq(r as GenerateRequest<unknown>);
    return { ok: false, error: "captured (not sent)", usage: { provider: "codex", model: FIXED.model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "not sent" } };
  } };
}
const reqInfo = (r: GenerateRequest<unknown>) => { const chars = r.system.length + r.prompt.length; return { hash: requestHash(r, ID), chars, est: codexInputTokens(chars), system: r.system, prompt: r.prompt }; };

// ---------------------------------------------------------------------------
// verify-a
// ---------------------------------------------------------------------------
async function verifyA() {
  const { evidence } = await evidenceFrom("prorez_affirm");
  const d = docs();
  const planned = json<{ steps: { id: string; hash: string }[] }>("docs/cl/LETTER_BASELINE_PLAN.json").steps;
  const out: Record<string, { approved: string; now: string; same: boolean }> = {};
  for (const k of KEYS) {
    let req: GenerateRequest<unknown> | null = null;
    await runLetterGeneration({ evidence, job: d[k].job, resume: d[k].resume, options: OPTIONS, mode: "professional", choice: choice(), makeProvider: () => sink((r) => { req = r; }) });
    if (!req) die(`no CL-A request captured for ${k}`);
    const h = requestHash(req, ID); const approved = planned.find((s) => s.id === `cl_base_${k}`)?.hash ?? "?";
    out[k] = { approved, now: h, same: approved === h };
  }
  console.log(JSON.stringify(out, null, 1));
  if (Object.values(out).some((x) => !x.same)) process.exit(1);
}

// ---------------------------------------------------------------------------
// replay (CL-A letters through old vs new validators)
// ---------------------------------------------------------------------------
type Brief = { kind: string; severity: string; review?: string; location: string; text: string; message: string };
const brief = (i: GuardIssue): Brief => ({ kind: i.kind, severity: i.severity, ...(i.review ? { review: i.review } : {}), location: i.location, text: i.text.slice(0, 160), message: i.message.slice(0, 220) });

async function replay() {
  const { evidence } = await evidenceFrom("prorez_affirm");
  const d = docs();
  const letters = Object.fromEntries(KEYS.map((k) => [k, json<LetterContent>(path.join(CLA_RUN, k, "content.json"))])) as Record<Key, LetterContent>;
  const prefs = frozenPrefs(evidence);
  const rows: Record<string, unknown> = {};
  for (const k of KEYS) {
    const before = json<{ guard: GuardIssue[] }>(path.join(CLA_RUN, k, "summary.json")).guard;
    const jt = { title: d[k].job.title, company: d[k].job.company, text: d[k].job.description };
    const s = letterSettings({ letterPreferences: prefs } as Evidence, null, d[k].job);
    const after = guardLetter(letters[k], evidence, jt, s.guard);
    const names = (j: Key) => ({ title: d[j].job.title, company: d[j].job.company, names: DOCS[j].display ? [DOCS[j].display!] : [] });
    const others: OtherLetter[] = KEYS.filter((j) => j !== k).map((j) => ({ label: DOCS[j].display ?? d[j].job.company, content: letters[j], job: names(j) }));
    const style = letterStyleChecks(letters[k], names(k), others);
    const rescaffold = letterScaffold(evidence, d[k].job, OPTIONS, letters[k].paragraphs, TODAY, { displayName: s.display });
    rows[k] = {
      before: { blocking: before.filter((i) => i.severity === "blocking").map(brief), warnings: before.filter((i) => i.severity !== "blocking").map(brief) },
      after: { blocking: after.filter((i) => i.severity === "blocking").map(brief), semantic: after.filter((i) => i.review === "semantic").map(brief), warnings: after.filter((i) => i.severity !== "blocking" && i.review !== "semantic").map(brief) },
      style: style.map((f) => ({ kind: f.kind, location: f.location, other: f.other, message: f.message.slice(0, 200) })),
      recipient: { before: letters[k].recipient.company, after: rescaffold.recipient.company, fileTitle: documentTitle(letters[k].header.name, "cover_letter", s.display ?? d[k].job.company) },
    };
  }
  writeAtomic("docs/cl/LETTER_VALIDATION_REPLAY.json", JSON.stringify(rows, null, 1));
  const R = rows as Record<Key, { before: { blocking: Brief[]; warnings: Brief[] }; after: { blocking: Brief[]; semantic: Brief[]; warnings: Brief[] }; style: { kind: string; location: string; other: string | null; message: string }[]; recipient: { before: string; after: string; fileTitle: string } }>;
  const line = (b: Brief) => `${b.kind}${b.review ? " (needs confirming)" : ""} — ${b.location}: “${b.text.slice(0, 90)}”`;
  const md = KEYS.map((k) => `### ${d[k].job.company} — ${d[k].job.title}

| | Old guard (CL-A) | New guard (CL2) |
|---|---|---|
| Blocking | ${R[k].before.blocking.map(line).join("<br>") || "none"} | ${R[k].after.blocking.map(line).join("<br>") || "none"} |
| Needs confirming | n/a | ${R[k].after.semantic.map(line).join("<br>") || "none"} |
| Other warnings | ${R[k].before.warnings.length} | ${R[k].after.warnings.length} |

Recipient line: “${R[k].recipient.before}” → “${R[k].recipient.after}”. Style findings: ${R[k].style.length ? R[k].style.map((f) => `${f.kind}${f.other ? ` (with ${f.other})` : ""}`).join("; ") : "none"}.
`).join("\n");
  writeAtomic("docs/cl/LETTER_VALIDATION_REPLAY.md", `# CL-A letters through the CL2 validators (0 model calls)

Same three saved letters (\`${CLA_RUN.replace(PRIV, "private")}\`), same evidence snapshot as CL-A (\`prorez_affirm\`). Display names: GDMSI → “${DOCS.embedded.display}”, Rivianvw → “${DOCS.mldata.display}”.

${md}`);
  console.log(JSON.stringify(Object.fromEntries(KEYS.map((k) => [k, { beforeBlocking: R[k].before.blocking.length, afterBlocking: R[k].after.blocking.length, semantic: R[k].after.semantic.length, style: R[k].style.length }]))));
}

// ---------------------------------------------------------------------------
// plan / run
// ---------------------------------------------------------------------------
async function inputs() {
  const A = await evidenceFrom("prorez_affirm"), B = await evidenceFrom("prorez_cl_b");
  const d = docs();
  const prefs = frozenPrefs(B.evidence);
  const settings = Object.fromEntries(KEYS.map((k) => [k, letterSettings({ letterPreferences: prefs } as Evidence, null, d[k].job)])) as Record<Key, ReturnType<typeof letterSettings>>;
  const claLetters = Object.fromEntries(KEYS.map((k) => [k, json<LetterContent>(path.join(CLA_RUN, k, "content.json"))])) as Record<Key, LetterContent>;
  return { A, B, d, prefs, settings, claLetters };
}
type Inputs = Awaited<ReturnType<typeof inputs>>;

const genArgs = (i: Inputs, k: Key) => ({ evidence: i.B.evidence, job: i.d[k].job, resume: i.d[k].resume, options: OPTIONS, mode: "professional" as const, choice: choice(),
  writer: "v2" as const, voice: i.settings[k].voice, employerNotes: i.settings[k].employerNotes, companyDisplay: i.settings[k].display, now: NOW });
const reviewArgs = (i: Inputs, k: Key, letter: LetterContent, renderer: () => Promise<PdfRenderer>) => ({
  letter: { id: BLIND[`${letter === i.claLetters[k] ? "A" : "B"}:${k}`] ?? "L", version: 1, content: letter }, resume: { id: `resume-${k}`, content: i.d[k].resume },
  evidence: i.B.evidence, job: i.d[k].job, mode: "professional" as const, choice: choice(), template: defaultFormat("classic"), renderer,
  review: "v2" as const, voice: i.settings[k].voice, guard: i.settings[k].guard, now: NOW });
const keepOpen = (r: PdfRenderer) => async () => ({ ...r, close: async () => undefined }) as PdfRenderer;

function implFingerprint() {
  const files = [
    "scripts/letter-cl-b.ts", "lib/benchmark/m16j.ts", "lib/benchmark/cross-role.ts", "lib/intelligence/pipeline.ts", "lib/intelligence/prompts.ts", "lib/intelligence/config.ts",
    "lib/intelligence/evidence.ts", "lib/intelligence/job.ts", "lib/intelligence/eligibility.ts", "lib/intelligence/letter.ts", "lib/intelligence/letter-style.ts",
    "lib/studio/facts.ts", "lib/studio/letter-claims.ts", "lib/studio/letter-settings.ts", "lib/studio/voice-profile.ts", "lib/studio/proposals.ts", "lib/studio/service.ts",
    "lib/studio/content.ts", "lib/studio/render.ts", "lib/studio/format.ts", "lib/studio/skills/cover-letter-writer-v2/SKILL.md",
  ].sort();
  const per = Object.fromEntries(files.map((f) => [f, createHash("sha256").update(readFileSync(f, "utf8").split("\r").join("")).digest("hex").slice(0, 16)]));
  let gitHead = "unknown"; try { gitHead = execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim(); } catch { /* not a checkout */ }
  return { fingerprint: sha256(JSON.stringify(per)).slice(0, 16), files: per, gitHead };
}

async function capturePlan(i: Inputs) {
  const gen: { id: string; doc: Key; hash: string; chars: number; est: number; units: number; system: string; prompt: string }[] = [];
  for (const k of KEYS) {
    let req: GenerateRequest<unknown> | null = null;
    await runLetterGeneration({ ...genArgs(i, k), makeProvider: () => sink((r) => { req = r; }) });
    if (!req) die(`no CL-B request for ${k}`);
    const info = reqInfo(req); gen.push({ id: `clb_gen_${k}`, doc: k, units: (info.prompt.match(/^\s*(?:A\d+:|<unit id=")/gm) ?? []).length, ...info });
  }
  const renderer = await createChromiumRenderer();
  const reviewA: { id: string; doc: Key; blind: string; hash: string; chars: number; est: number; system: string; prompt: string }[] = [];
  try {
    for (const k of KEYS) {
      let req: GenerateRequest<unknown> | null = null;
      await runLetterReview({ ...reviewArgs(i, k, i.claLetters[k], keepOpen(renderer)), makeProvider: () => sink((r) => { req = r; }) });
      if (!req) die(`no CL-A review request for ${k}`);
      reviewA.push({ id: `clb_review_a_${k}`, doc: k, blind: BLIND[`A:${k}`], ...reqInfo(req) });
    }
  } finally { await renderer.close(); }
  // CL-B review requests depend on the generated letters: fixed parts + a size bound, never an exact hash.
  const systemHash = sha256(LETTER_REVIEW_SYSTEM_V2);
  const reviewB = KEYS.map((k) => {
    const a = reviewA.find((r) => r.doc === k)!;
    // Bound: the CL-A review request for the same posting plus a letter of up to 450 words (~3,600 chars) of difference.
    const maxChars = a.chars + 3_600;
    return { id: `clb_review_b_${k}`, doc: k, blind: BLIND[`B:${k}`], systemHash, maxChars, est: codexInputTokens(maxChars) };
  });
  return { gen, reviewA, reviewB };
}
type Captured = Awaited<ReturnType<typeof capturePlan>>;
const ceilings = () => ({ providerAttempts: 9, inputTokens: 3 * CAP.gen.input + 6 * CAP.review.input, outputTokens: 3 * CAP.gen.output + 6 * CAP.review.output });
function approvalHash(i: Inputs, c: Captured) {
  return sha256(JSON.stringify({
    stage: "cl-b", model: ID, options: OPTIONS, writer: LETTER_VERSIONS.v2, ceilings: ceilings(), caps: CAP, blind: BLIND,
    gen: c.gen.map((g) => [g.id, g.hash]), reviewA: c.reviewA.map((r) => [r.id, r.hash]), reviewB: c.reviewB.map((r) => [r.id, r.systemHash, r.maxChars]),
    evidenceA: contentHash(i.A.evidence), evidenceB: contentHash(i.B.evidence), prefs: contentHash(i.prefs), letters: KEYS.map((k) => contentHash(i.claLetters[k])),
    docs: KEYS.map((k) => [k, contentHash(i.d[k].resume), i.d[k].job.hash]),
  })).slice(0, 16);
}

function evidenceDiff(a: Evidence, b: Evidence): string[] {
  const ta = new Map(a.experiences.flatMap((e) => e.accomplishments.map((x) => [x.id, x.text] as const)));
  const out: string[] = [];
  for (const e of b.experiences) for (const x of e.accomplishments) {
    const was = ta.get(x.id);
    if (was === undefined) out.push(`added: ${x.text.slice(0, 140)}`);
    else if (was !== x.text) out.push(`changed: “${was.slice(0, 80)}…” → “${x.text.slice(0, 160)}…”`);
    const sa = a.experiences.flatMap((y) => y.accomplishments).find((y) => y.id === x.id)?.structured;
    if (JSON.stringify(sa ?? null) !== JSON.stringify(x.structured ?? null) && was === x.text) out.push(`structured detail changed: ${x.text.slice(0, 100)}`);
  }
  return out;
}

async function plan() {
  const i = await inputs();
  const c = await capturePlan(i);
  const hash = approvalHash(i, c), impl = implFingerprint(), ceil = ceilings();
  const estIn = [...c.gen, ...c.reviewA, ...c.reviewB].reduce((s, r) => s + r.est, 0);
  const over = [...c.gen.filter((g) => g.est > CAP.gen.input), ...c.reviewA.filter((r) => r.est > CAP.review.input), ...c.reviewB.filter((r) => r.est > CAP.review.input)].map((r) => r.id);
  const diff = evidenceDiff(i.A.evidence, i.B.evidence);
  const eligible = (e: Evidence) => e.experiences.reduce((s, x) => s + x.accomplishments.length, 0);
  const voiceItems = Object.fromEntries(KEYS.map((k) => [k, i.settings[k].profile.items.filter((x) => x.status === "owner_confirmed").length]));
  const J = {
    stage: "cl-b", approvalHash: hash, implementation: impl, model: ID, options: OPTIONS, versions: { cla: { writer: "letter-generate-v1" }, clb: LETTER_VERSIONS.v2, reviewer: LETTER_VERSIONS.v2.review },
    generation: c.gen.map(({ system: _s, prompt: _p, ...g }) => ({ ...g, cap: CAP.gen })),
    critiqueA: c.reviewA.map(({ system: _s, prompt: _p, ...r }) => ({ ...r, cap: CAP.review })),
    critiqueB: c.reviewB.map((r) => ({ ...r, cap: CAP.review, contract: "letter-review-v2 system (hash fixed) + prompt built by runLetterReview from: the CL-B letter generated by the matching clb_gen call, the same résumé, posting, CL-B evidence, voice block and guard options as critiqueA; refused if over maxChars." })),
    ceilings: ceil, expected: { inputEstimate: estIn, inputCalibrated: Math.round(estIn * CALIBRATION), outputReserved: 3 * RESERVE.gen + 6 * RESERVE.review },
    latencySeconds: [9 * 45, 9 * 100], overCap: over,
    evidence: { cla: { eligible: contentHash(i.A.evidence), accomplishments: eligible(i.A.evidence) }, clb: { eligible: contentHash(i.B.evidence), accomplishments: eligible(i.B.evidence) }, differences: diff },
    voiceProfile: { prefsHash: contentHash(i.prefs), confirmedItems: voiceItems, profileHashes: Object.fromEntries(KEYS.map((k) => [k, i.settings[k].profileHash])) },
    blind: "Critique ids L1–L6 are assigned per posting with the A/B order varied; the mapping is stored only in this plan and the run manifest, never in a request.",
  };
  writeAtomic("docs/cl/LETTER_CLB_PLAN.json", JSON.stringify(J, null, 1));
  for (const r of [...c.gen, ...c.reviewA]) writeAtomic(path.join(OUT, "plan", `${r.id}.request.txt`), `${r.system}\n\n=== PROMPT ===\n\n${r.prompt}`);
  const g = c.gen.map((r) => `| ${r.id} | ${i.d[r.doc].job.company} | \`${r.hash}\` | ${n(r.est)} | ${r.units} | ${n(CAP.gen.input)} / ${n(CAP.gen.output)} |`).join("\n");
  const ra = c.reviewA.map((r) => `| ${r.id} (${r.blind}) | CL-A letter, ${i.d[r.doc].job.company} | \`${r.hash}\` | ${n(r.est)} | ${n(CAP.review.input)} / ${n(CAP.review.output)} |`).join("\n");
  const rb = c.reviewB.map((r) => `| ${r.id} (${r.blind}) | CL-B letter, ${i.d[r.doc].job.company} | dynamic: system \`${r.systemHash.slice(0, 16)}\`, ≤ ${n(r.maxChars)} chars | ≤ ${n(r.est)} | ${n(CAP.review.input)} / ${n(CAP.review.output)} |`).join("\n");
  writeAtomic("docs/cl/LETTER_CLB_PLAN.md", `# Cover Letter Studio — CL-B comparison plan (not approved)

Approval hash **\`${hash}\`** · implementation fingerprint \`${impl.fingerprint}\` (git ${impl.gitHead} + working tree) · ${ID.model}, ${ID.effort} effort.

**What is compared.** CL-A (preserved: \`letter-generate-v1\`, ranked \`evidencePack\`, run \`${CLA_RUN.split("/").pop()}\`) against CL-B (\`${LETTER_VERSIONS.v2.writer}\` + \`cover-letter-writer-v2\`, every eligible item, voice profile, display names). Same postings, same accepted Direct V2.1 résumés, same options (formal, standard). **The evidence differs** (owner-confirmed ATCO/ParaGuardian reconciliation, below), so this is a system comparison, not an isolated prompt experiment.

## Generation (3 calls, exact)
| Call | Posting | Request hash | Est. input | Units in request | Cap in / out |
|---|---|---|---:|---:|---:|
${g}

## Critique (6 calls, one reviewer: \`${LETTER_VERSIONS.v2.review}\`, same CL-B evidence for all six, neutral ids)
| Call | Letter | Request | Est. input | Cap in / out |
|---|---|---|---:|---:|
${ra}
${rb}

- Ceilings: ${ceil.providerAttempts} attempts, ${n(ceil.inputTokens)} input, ${n(ceil.outputTokens)} output (reasoning included). Expected ≈ ${n(Math.round(estIn * CALIBRATION))} input after calibration; ${n(3 * RESERVE.gen + 6 * RESERVE.review)} output reserved.
- Latency: about ${Math.round(9 * 45 / 60)}–${Math.round(9 * 100 / 60)} minutes of model time.
- One attempt per call; no retry, repair or fallback. A generation failure skips that posting's CL-B critique; nothing is re-sent.
- Pre-send: every exact request is recomputed and refused if its hash differs; each CL-B critique request is refused if its system prompt hash differs or it exceeds its size bound.
- Evidence: CL-A eligible \`${contentHash(i.A.evidence)}\` (${eligible(i.A.evidence)} items); CL-B eligible \`${contentHash(i.B.evidence)}\` (${eligible(i.B.evidence)} items). Differences:
${diff.map((x) => `  - ${x}`).join("\n") || "  - none"}
- Voice profile snapshot \`${contentHash(i.prefs)}\`: ${Object.values(voiceItems).some((x) => x) ? `${JSON.stringify(voiceItems)} confirmed items per posting` : "**empty** (no confirmed items). The owner's Voice Profile material is not stored anywhere yet; importing it changes the CL-B generation and critique hashes and this approval hash."}${over.length ? `\n- **Over cap:** ${over.join(", ")}` : ""}

Command (only after approval), from \`apps/web\`:
\`PROREZ_STUDIO_FALLBACK=none PROREZ_LETTER_CLB_APPROVED=${hash} node node_modules/tsx/dist/cli.mjs scripts/letter-cl-b.ts run\`
`);
  console.log(JSON.stringify({ approvalHash: hash, implementation: impl.fingerprint, generation: J.generation, critiqueA: J.critiqueA, critiqueB: J.critiqueB, ceilings: ceil, expected: J.expected, overCap: over, evidenceDiff: diff.length }, null, 1));
}

async function run() {
  if (!process.env.PROREZ_LETTER_CLB_APPROVED) die("PROREZ_LETTER_CLB_APPROVED is not set.");
  if (process.env.OPENAI_API_KEY) die("OPENAI_API_KEY is set: paid API billing must not be reachable.");
  if ((process.env.PROREZ_STUDIO_FALLBACK ?? "") !== "none") die("PROREZ_STUDIO_FALLBACK must be 'none'.");
  const i = await inputs();
  const c = await capturePlan(i);
  const hash = approvalHash(i, c);
  if (process.env.PROREZ_LETTER_CLB_APPROVED !== hash) die(`approval does not match the current plan (${hash}).`);
  const dir = path.join(OUT, new Date().toISOString().replace(/[:.]/g, "-"));
  writeAtomic(path.join(dir, "manifest.json"), JSON.stringify({ stage: "cl-b", approvalHash: hash, implementation: implFingerprint(), model: ID, blind: BLIND, startedAt: new Date().toISOString() }, null, 1));
  const journal = new ResponseJournal(path.join(dir, "responses"));
  const steps = [...c.gen.map((g) => ({ id: g.id, est: g.est, reserve: RESERVE.gen })), ...c.reviewA.map((r) => ({ id: r.id, est: r.est, reserve: RESERVE.review })), ...c.reviewB.map((r) => ({ id: r.id, est: r.est, reserve: RESERVE.review }))];
  const ledger = new RunLedger({ plan: steps.map((s) => ({ id: s.id, arm: "shared" as const, kind: "ats_context" as const, attempts: 1 as const, note: "letter", reserve: { input: s.est, output: s.reserve } })), ceilings: ceilings() });
  const refusals: string[] = [];
  const sentDir = path.join(dir, "sent");
  for (const s of existsSync(sentDir) ? readdirSync(sentDir).map((f) => f.replace(/\.json$/, "")) : []) ledger.note(s);
  const gate = (id: string, ok: (r: GenerateRequest<unknown>) => string | null, cap: number): StudioProvider => {
    const marked = (inner: StudioProvider): StudioProvider => ({ name: inner.name, model: inner.model, async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
      const why = ok(req as GenerateRequest<unknown>);
      if (why) { refusals.push(`${id}: ${why}`); return { ok: false, error: why, usage: { provider: inner.name, model: inner.model, inputTokens: 0, outputTokens: 0, costUsd: 0, costNote: "not sent" } }; }
      writeAtomic(path.join(sentDir, `${id}.json`), JSON.stringify({ step: id, at: new Date().toISOString(), request: requestHash(req as GenerateRequest<unknown>, ID) }));
      return inner.generate(req);
    } });
    return journaledStep(cappedStep(marked(guardedStep(defaultMakeProvider()(choice()), ledger, id)), id, cap, refusals), journal, id, ID);
  };
  const renderer = await createChromiumRenderer();
  const results: Record<string, unknown> = {};
  const clb: Partial<Record<Key, LetterContent>> = {};
  try {
    for (const g of c.gen) {
      const t0 = Date.now();
      const r = await runLetterGeneration({ ...genArgs(i, g.doc), makeProvider: () => gate(g.id, (req) => requestHash(req, ID) === g.hash ? null : "request differs from the approved hash; not sent", CAP.gen.input) });
      if (!r.ok) { results[g.id] = { ok: false, error: r.error, latencyMs: Date.now() - t0 }; continue; }
      const { paragraphs, dropped } = toParagraphs(r.value.paragraphs, r.aliases);
      const s = i.settings[g.doc];
      const content = letterScaffold(i.B.evidence, i.d[g.doc].job, OPTIONS, paragraphs, TODAY, { displayName: s.display, basis: { resumeVersionId: `resume-${g.doc}`, resumeContentHash: contentHash(i.d[g.doc].resume) } });
      clb[g.doc] = content;
      const d = path.join(dir, g.doc);
      writeAtomic(path.join(d, "content.json"), JSON.stringify(content, null, 1));
      const fmt = toFormat(defaultFormat("classic"));
      writeFileSync(path.join(d, "letter.pdf"), await renderer.render(blocksToHtml(letterBlocks(content), { title: documentTitle(content.header.name, "cover_letter", s.display ?? i.d[g.doc].job.company), kind: "cover_letter", format: fmt, fonts: await inlineFonts(fmt.template) })));
      const m = await renderAndMeasure(content, defaultFormat("classic"), renderer, s.display ?? i.d[g.doc].job.company);
      const jt = { title: i.d[g.doc].job.title, company: i.d[g.doc].job.company, text: i.d[g.doc].job.description };
      results[g.id] = { ok: true, latencyMs: Date.now() - t0, usage: r.usage, words: wordCount(content.paragraphs.map((p) => p.text).join(" ")), pages: m.pages, dropped, motivationQuestions: r.value.motivationQuestions, guard: guardLetter(content, i.B.evidence, jt, s.guard).map(brief) };
    }
    const review = async (id: string, doc: Key, letter: LetterContent, check: (req: GenerateRequest<unknown>) => string | null) => {
      const t0 = Date.now();
      const r = await runLetterReview({ ...reviewArgs(i, doc, letter, keepOpen(renderer)), makeProvider: () => gate(id, check, CAP.review.input) });
      results[id] = r.ok ? { ok: true, latencyMs: Date.now() - t0, score: r.result.review.score, categories: r.result.review.categories, recommendations: r.result.recommendations, factualReview: r.result.factualReview, factual: r.result.factual, usage: r.result.usage } : { ok: false, error: r.error, latencyMs: Date.now() - t0 };
    };
    for (const a of c.reviewA) await review(a.id, a.doc, i.claLetters[a.doc], (req) => requestHash(req, ID) === a.hash ? null : "request differs from the approved hash; not sent");
    for (const b of c.reviewB) {
      const letter = clb[b.doc];
      if (!letter) { results[b.id] = { ok: false, error: "skipped: no CL-B letter for this posting" }; continue; }
      await review(b.id, b.doc, letter, (req) => sha256(req.system) !== b.systemHash ? "system prompt differs from the approved one; not sent" : req.system.length + req.prompt.length > b.maxChars ? "request exceeds its approved size bound; not sent" : null);
    }
  } finally { await renderer.close(); }
  writeAtomic(path.join(dir, "results-run.json"), JSON.stringify({ approvalHash: hash, attempts: ledger.attempts, refusals, results }, null, 1));
  console.log(JSON.stringify({ dir, sent: ledger.sent, input: ledger.inputSpent, output: ledger.outputSpent, refusals, ok: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, (v as { ok: boolean }).ok])) }, null, 1));
}

const cmd = process.argv[2];
(cmd === "verify-a" ? verifyA() : cmd === "replay" ? replay() : cmd === "plan" ? plan() : cmd === "run" ? run() : die("usage: verify-a | replay | plan | run"))
  .then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
