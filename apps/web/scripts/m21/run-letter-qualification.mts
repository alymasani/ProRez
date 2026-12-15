/**
 * Staged Cover Letter Qualification Benchmark (Stage 1 = 4 calls, Stage 1 v3.1 follow-up = 3 calls, Stage 2 = 8 calls).
 *
 * Strictly DRY-RUN by default (0 AI calls). Live execution requires an explicit owner-authorized flag:
 *   --authorize-stage1          Runs Stage 1 (Affirm Backend: Writer v2 vs Writer v3, scored by Critique v3 = 4 calls).
 *   --authorize-stage1-v31      Runs 3-call follow-up (reused Stage 1 v3 + Writer v3.1 + 2 Critique v3.1).
 *   --authorize-stage1-v31-ei   Runs 3-arm Affirm comparison (reused v3 vs v3.1 JD-only vs v3.1 + Employer Intelligence: 1 Gemini + 5 Astra = 6 calls).
 *   --authorize-stage2          Runs Stage 2 (ML/Data + Embedded: 8 calls, gated on Stage 1 owner sign-off).
 *
 * Outputs anonymized A/B letters for owner blind review under git-ignored `docs/cl/private/qualification-.../`,
 * with a separate sealed key file mapping A/B -> writer version + Critique scores + exact token/latency telemetry.
 * Never modifies production env flags or defaults (`PROREZ_LETTER_WRITER` / `PROREZ_LETTER_REVIEW` stay on `v2`).
 */
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { getPrisma } from "../../lib/db/client";
import { loadEvidence } from "../../lib/studio/master";
import { loadJobContext } from "../../lib/studio/service";
import { letterSettings } from "../../lib/studio/letter-settings";
import { applicationFormat, type FormatPreferences } from "../../lib/studio/format";
import { defaultMakeProvider, runLetterGeneration, runLetterReview } from "../../lib/intelligence/pipeline";
import { intelConfigFromEnv, modelFor } from "../../lib/intelligence/config";
import { createGeminiGroundedResearcher, formatEmployerIntelligenceBlock, resolveEmployerIntelligence } from "../../lib/intelligence/employer-intelligence";
import { studioAiConfigFromEnv } from "../../lib/studio/providers";
import type { LetterContent, ResumeContent } from "../../lib/studio/content";
import { displayEmployerName } from "../../lib/jobs/employer-display";

const STAGE1_BACKEND_JOB_ID = "job-cdcfa74f-684f-43d3-8fdb-2609d8c5f1c9"; // Affirm — Software Engineer I, Backend
const STAGE1_BACKEND_APP_ID = "app-3f1c1354-b065-41c1-aabf-e2b635e1daf8";
const STAGE1_BACKEND_RESUME_ID = "res-525368eb-40ab-431e-b55a-51ecd2e5e79d"; // Affirm Résumé v6 (Jake's)
const STAGE1_SAVED_DIR = path.join(process.cwd(), "docs", "cl", "private", "qualification-stage1-2026-12-15T04-49-37-232Z");

async function loadSavedStage1V3Paragraphs(): Promise<string[]> {
  const [blindMd, sealedRaw] = await Promise.all([
    readFile(path.join(STAGE1_SAVED_DIR, "BLIND_AB_REVIEW.md"), "utf8"),
    readFile(path.join(STAGE1_SAVED_DIR, "sealed-key.json"), "utf8"),
  ]);
  const sealed = JSON.parse(sealedRaw) as { mapping: { A: string; B: string } };
  const letterHeading = sealed.mapping.A === "v3" ? "## Letter A" : "## Letter B";
  const start = blindMd.indexOf(letterHeading);
  if (start < 0) throw new Error("Could not locate saved Stage 1 v3 letter");
  const after = blindMd.slice(start + letterHeading.length);
  const sep = after.indexOf("\n---");
  const section = (sep >= 0 ? after.slice(0, sep) : after).trim();
  return section.split(/\r?\n\r?\n+/).map((p) => p.trim()).filter(Boolean);
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const runStage1 = args.has("--authorize-stage1");
  const runStage1V31 = args.has("--authorize-stage1-v31");
  const runStage1V31Ei = args.has("--authorize-stage1-v31-ei");
  const runStage2 = args.has("--authorize-stage2");
  const dryRun = !runStage1 && !runStage1V31 && !runStage1V31Ei && !runStage2;

  const db = getPrisma();
  try {
    const owner = await db.appUser.findFirstOrThrow({ where: { role: "owner" }, select: { id: true } });
    const [evidence, job, resumeRow] = await Promise.all([
      loadEvidence(db, owner.id),
      loadJobContext(db, STAGE1_BACKEND_JOB_ID),
      db.resumeArtifact.findUniqueOrThrow({
        where: { id: STAGE1_BACKEND_RESUME_ID },
        select: { id: true, version: true, content: true },
      }),
    ]);
    if (!job) throw new Error("Stage 1 backend job not found");

    const ls = letterSettings(evidence, STAGE1_BACKEND_APP_ID, { company: job.company });
    const intelCfg = intelConfigFromEnv();
    const writerChoice = modelFor("professional", intelCfg, "letterGenerate");
    const reviewChoice = modelFor("professional", intelCfg, "letterReview");
    const resumeContent = resumeRow.content as unknown as ResumeContent;

    const savedV3Paragraphs = await loadSavedStage1V3Paragraphs().catch(() => []);
    const summary = {
      mode: dryRun ? "DRY_RUN (0 AI calls)" : runStage1V31 ? "LIVE_STAGE_1_V31_FOLLOWUP (3 AI calls)" : runStage1 ? "LIVE_STAGE_1 (4 AI calls)" : "LIVE_STAGE_2 (8 AI calls)",
      stage1V31FollowUp: {
        roleFamily: "backend_fullstack",
        jobId: job.id,
        company: displayEmployerName(job.company),
        title: job.title,
        resumeId: resumeRow.id,
        resumeVersion: resumeRow.version,
        writerModel: writerChoice,
        reviewModel: reviewChoice,
        voiceProfileVersion: ls.profile.version,
        approvedOwnerSamples: (ls.profile.styleExemplars ?? []).filter((e) => e.verdict === "approved" && e.origin === "owner_written").length
          + ls.profile.samples.filter((s) => s.status === "owner_confirmed").length,
        rejectedExamples: (ls.profile.styleExemplars ?? []).filter((e) => e.verdict === "rejected").length,
        reusedStage1V3Paragraphs: savedV3Paragraphs.length,
        estimatedCalls: 3,
        estimatedTokens: { input: 65_000, output: 4_000 },
      },
      stage1V31WithEmployerIntelPlan: {
        flag: "--authorize-stage1-v31-ei",
        arms: ["reused_stage1_v3", "v3.1_jd_only", "v3.1_with_employer_intelligence"],
        reusedStage1V3Paragraphs: savedV3Paragraphs.length,
        geminiModel: studioAiConfigFromEnv().gemini.model,
        geminiKeyConfigured: Boolean(studioAiConfigFromEnv().gemini.key),
        estimatedCalls: { geminiResearch: 1, astraWriter: 2, astraCritiqueV31: 3, total: 6 },
        estimatedTokens: { geminiInput: 900, geminiOutput: 500, astraInput: 109_000, astraOutput: 6_200 },
        estimatedLatencySeconds: "90–140s",
      },
      stage2Plan: {
        status: "gated_on_stage1_owner_approval",
        roleFamilies: ["ml_data", "embedded"],
        estimatedCalls: 8,
        estimatedTokens: { input: 184_000, output: 14_000 },
      },
    };

    if (dryRun) {
      console.log(JSON.stringify(summary, null, 2));
      return;
    }

    if (runStage2) {
      console.log(JSON.stringify({ ok: false, message: "Stage 2 requires Stage 1 owner sign-off first. Pass Stage 2 job IDs after Stage 1 review." }, null, 2));
      return;
    }

    if (runStage1V31) {
      if (!savedV3Paragraphs.length) throw new Error("Saved Stage 1 v3 letter not found");
      const startedAll = Date.now();
      const makeProvider = defaultMakeProvider();
      const fmt = applicationFormat(evidence.letterPreferences as FormatPreferences, STAGE1_BACKEND_APP_ID);
      const outDir = path.join(process.cwd(), "docs", "cl", "private", `qualification-stage1-v31-${new Date().toISOString().replace(/[:.]/g, "-")}`);
      await mkdir(outDir, { recursive: true });

      // 1. Generate 1 new letter using Writer v3.1 (JD-only; Arm C blocked by Gemini grounding Terms preflight)
      const genStart = Date.now();
      const genV31 = await runLetterGeneration({
        evidence,
        job,
        resume: resumeContent,
        options: { tone: "formal", length: "standard", instructions: "" },
        mode: "professional",
        choice: writerChoice,
        makeProvider,
        writer: "v3",
        voice: ls.voice,
        employerNotes: ls.employerNotes,
        companyDisplay: ls.display ?? displayEmployerName(job.company),
      });
      const genLatencyMs = Date.now() - genStart;
      if (!genV31.ok) throw new Error(`Writer v3.1 failed: ${genV31.error}`);

      const contentV31: LetterContent = {
        kind: "cover_letter",
        header: resumeContent.header,
        date: new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }),
        recipient: { company: ls.display ?? displayEmployerName(job.company), lines: [] },
        greeting: "Dear Hiring Team,",
        paragraphs: genV31.value.paragraphs.map((p, i) => ({
          id: `p${i + 1}`,
          text: p.text,
          sourceIds: p.sources.map((s) => {
            const k = s.trim().toUpperCase();
            const id = genV31.aliases.toId.get(k);
            return id ? (k.startsWith("E") ? `exp:${id}` : id) : s;
          }),
          origin: "ai" as const,
        })),
        closing: "Sincerely,",
        signature: resumeContent.header.name,
        tone: "formal",
        length: "standard",
      };

      // 2. Reuse saved Stage 1 Writer v3 letter (historical baseline; 0 regeneration calls)
      const contentV3: LetterContent = {
        ...contentV31,
        paragraphs: savedV3Paragraphs.map((text, i) => ({ id: `p${i + 1}`, text, sourceIds: [], origin: "ai" as const })),
      };

      // 3. Evaluate both with Critique v3.1 using identical factual reference set and hidden generator identities (2 calls)
      const revStart = Date.now();
      const [revV3, revV31] = await Promise.all([
        runLetterReview({
          letter: { id: "qual-arm-1", version: 1, content: contentV3 },
          resume: { id: resumeRow.id, content: resumeContent },
          evidence,
          job,
          mode: "professional",
          choice: reviewChoice,
          makeProvider,
          template: fmt,
          review: "v3",
          voice: ls.voice,
          guard: ls.guard,
        }),
        runLetterReview({
          letter: { id: "qual-arm-2", version: 1, content: contentV31 },
          resume: { id: resumeRow.id, content: resumeContent },
          evidence,
          job,
          mode: "professional",
          choice: reviewChoice,
          makeProvider,
          template: fmt,
          review: "v3",
          voice: ls.voice,
          guard: ls.guard,
        }),
      ]);
      const revLatencyMs = Date.now() - revStart;
      if (!revV3.ok) throw new Error(`Critique v3.1 failed on reused v3: ${revV3.error}`);
      if (!revV31.ok) throw new Error(`Critique v3.1 failed on v3.1: ${revV31.error}`);

      const totalLatencyMs = Date.now() - startedAll;
      const v31IsA = (randomBytes(1)[0] & 1) === 1;
      const letterA = v31IsA ? { arm: "v3.1_jd_only", content: contentV31 } : { arm: "v3_historical_baseline", content: contentV3 };
      const letterB = v31IsA ? { arm: "v3_historical_baseline", content: contentV3 } : { arm: "v3.1_jd_only", content: contentV31 };

      const blindMd = [
        `# Cover Letter Blind Review — ${displayEmployerName(job.company)} (${job.title})`,
        "",
        "## Letter A",
        "",
        ...letterA.content.paragraphs.map((p) => `${p.text}\n`),
        "---",
        "",
        "## Letter B",
        "",
        ...letterB.content.paragraphs.map((p) => `${p.text}\n`),
      ].join("\n");

      const usageSummary = (u: { inputTokens: number; outputTokens: number; cachedInputTokens?: number | null; reasoningTokens?: number | null; latencyMs?: number | null; model?: string | null; provider?: string | null; reasoningEffort?: string | null }) => ({
        provider: u.provider ?? null,
        model: u.model ?? null,
        reasoningEffort: u.reasoningEffort ?? null,
        inputTokens: u.inputTokens,
        cachedInputTokens: u.cachedInputTokens ?? null,
        outputTokens: u.outputTokens,
        reasoningTokens: u.reasoningTokens ?? null,
        totalTokens: u.inputTokens + u.outputTokens,
        latencyMs: u.latencyMs ?? null,
      });

      const allUsages = [genV31.usage, revV3.result.usage, revV31.result.usage];
      const aggregate = {
        totalCalls: 3,
        writerCalls: 1,
        critiqueCalls: 2,
        geminiResearchCalls: 0,
        inputTokens: allUsages.reduce((s, u) => s + u.inputTokens, 0),
        cachedInputTokens: allUsages.reduce((s, u) => s + (u.cachedInputTokens ?? 0), 0),
        outputTokens: allUsages.reduce((s, u) => s + u.outputTokens, 0),
        reasoningTokens: allUsages.reduce((s, u) => s + (u.reasoningTokens ?? 0), 0),
        totalTokens: allUsages.reduce((s, u) => s + u.inputTokens + u.outputTokens, 0),
        writerWallClockMs: genLatencyMs,
        critiqueWallClockMs: revLatencyMs,
        endToEndLatencyMs: totalLatencyMs,
      };

      await writeFile(path.join(outDir, "BLIND_AB_V3_VS_V31.md"), blindMd, "utf8");
      await writeFile(
        path.join(outDir, "sealed-key.json"),
        JSON.stringify(
          {
            runAt: new Date().toISOString(),
            mode: "two_arm_jd_only",
            compliancePreflight: {
              geminiGroundingStatus: "blocked_by_terms",
              reason: "Gemini API Additional Terms of Service (Grounding with Google Search) prohibit caching/storing Grounded Results (30-day Supabase cache / cross-application reuse) and piping Grounded Results to a third-party model (Astra) or exporting without mandatory Google Search Suggestions display. PROREZ_EMPLOYER_INTELLIGENCE kept OFF; Arm C not executed.",
            },
            historicalBaselineNote: "v3_historical_baseline was generated in Stage 1 (2026-12-15T04:49Z) before legacy Voice Profile openingStyle was cleared and before v3.1 opening/narrative refinements; treat as historical baseline rather than a controlled single-variable ablation.",
            voiceProfileCheck: {
              version: ls.profile.version,
              hasLegacyOpeningStyle: ls.voice.includes("openings:"),
              hasLegacyClosingStyle: ls.voice.includes("closings:"),
              hasApprovedOwnerSamples: ls.voice.includes("Owner-written style samples"),
            },
            mapping: { A: letterA.arm, B: letterB.arm },
            aggregateTelemetry: aggregate,
            v3_historical_baseline: {
              words: revV3.result.words,
              critiqueV31Score: revV3.result.review.score,
              critiqueV31Categories: revV3.result.review.categories,
              assessment: revV3.result.review.assessment,
              issues: revV3.result.review.issues,
              factualReview: revV3.result.factualReview ?? [],
              uncertainty: revV3.result.review.uncertainty,
              reviewUsage: usageSummary(revV3.result.usage),
            },
            v3_1_jd_only: {
              words: revV31.result.words,
              critiqueV31Score: revV31.result.review.score,
              critiqueV31Categories: revV31.result.review.categories,
              assessment: revV31.result.review.assessment,
              issues: revV31.result.review.issues,
              factualReview: revV31.result.factualReview ?? [],
              uncertainty: revV31.result.review.uncertainty,
              proposedMotivations: genV31.value.proposedMotivations ?? [],
              motivationQuestions: genV31.value.motivationQuestions ?? [],
              writerUsage: usageSummary(genV31.usage),
              reviewUsage: usageSummary(revV31.result.usage),
            },
          },
          null,
          2,
        ),
        "utf8",
      );

      console.log(JSON.stringify({ ok: true, outDir, blindReviewFile: path.join(outDir, "BLIND_AB_V3_VS_V31.md"), aggregate }, null, 2));
      return;
    }

    if (runStage1V31Ei) {
      if (!savedV3Paragraphs.length) throw new Error("Saved Stage 1 v3 letter not found");
      const makeProvider = defaultMakeProvider();
      const fmt = applicationFormat(evidence.letterPreferences as FormatPreferences, STAGE1_BACKEND_APP_ID);
      const aiCfg = studioAiConfigFromEnv();
      const outDir = path.join(process.cwd(), "docs", "cl", "private", `qualification-stage1-v31-ei-${new Date().toISOString().replace(/[:.]/g, "-")}`);
      await mkdir(outDir, { recursive: true });

      // 1. Grounded Employer Intelligence call (1 Gemini call, cached in Supabase)
      let geminiUsage: unknown = null;
      const eiRecord = await resolveEmployerIntelligence({
        db,
        userId: owner.id,
        applicationId: STAGE1_BACKEND_APP_ID,
        company: job.company,
        title: job.title,
        description: job.description,
        postingUrl: job.postingUrl,
        researcher: createGeminiGroundedResearcher(aiCfg.gemini),
        env: { ...process.env, PROREZ_EMPLOYER_INTELLIGENCE: "on" },
        onUsage: (u) => { geminiUsage = u; },
      });
      const eiBlock = formatEmployerIntelligenceBlock(eiRecord);

      const genArm = async (withEi: boolean) => {
        const gen = await runLetterGeneration({
          evidence,
          job,
          resume: resumeContent,
          options: { tone: "formal", length: "standard", instructions: "" },
          mode: "professional",
          choice: writerChoice,
          makeProvider,
          writer: "v3",
          voice: ls.voice,
          employerNotes: ls.employerNotes,
          employerIntelligence: withEi ? eiBlock : undefined,
          companyDisplay: ls.display ?? displayEmployerName(job.company),
        });
        if (!gen.ok) throw new Error(`Writer v3.1 (EI=${withEi}) failed: ${gen.error}`);
        const content: LetterContent = {
          kind: "cover_letter",
          header: resumeContent.header,
          date: new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }),
          recipient: { company: ls.display ?? displayEmployerName(job.company), lines: [] },
          greeting: "Dear Hiring Team,",
          paragraphs: gen.value.paragraphs.map((p, i) => ({
            id: `p${i + 1}`,
            text: p.text,
            sourceIds: p.sources.map((s) => gen.aliases.toId.get(s.trim().toUpperCase()) ?? s),
            origin: "ai" as const,
          })),
          closing: "Sincerely,",
          signature: resumeContent.header.name,
          tone: "formal",
          length: "standard",
        };
        return { content, usage: gen.usage, proposedMotivations: gen.value.proposedMotivations ?? [] };
      };

      const v31Plain = await genArm(false);
      const v31Ei = await genArm(true);
      const v3Reused: LetterContent = {
        ...v31Plain.content,
        paragraphs: savedV3Paragraphs.map((text, i) => ({ id: `p${i + 1}`, text, sourceIds: [], origin: "ai" as const })),
      };

      const [revV3, revV31Plain, revV31Ei] = await Promise.all([
        runLetterReview({ letter: { id: "qual-v3-reused", version: 1, content: v3Reused }, resume: { id: resumeRow.id, content: resumeContent }, evidence, job, mode: "professional", choice: reviewChoice, makeProvider, template: fmt, review: "v3", voice: ls.voice, guard: ls.guard }),
        runLetterReview({ letter: { id: "qual-v31-plain", version: 1, content: v31Plain.content }, resume: { id: resumeRow.id, content: resumeContent }, evidence, job, mode: "professional", choice: reviewChoice, makeProvider, template: fmt, review: "v3", voice: ls.voice, guard: ls.guard }),
        runLetterReview({ letter: { id: "qual-v31-ei", version: 1, content: v31Ei.content }, resume: { id: resumeRow.id, content: resumeContent }, evidence, job, mode: "professional", choice: reviewChoice, makeProvider, template: fmt, review: "v3", voice: ls.voice, employerIntelligence: eiBlock, guard: ls.guard }),
      ]);
      if (!revV3.ok || !revV31Plain.ok || !revV31Ei.ok) throw new Error("One or more Critique v3.1 calls failed");

      const arms = [
        { arm: "v3_reused", content: v3Reused },
        { arm: "v3.1_jd_only", content: v31Plain.content },
        { arm: "v3.1_with_employer_intel", content: v31Ei.content },
      ].sort(() => (randomBytes(1)[0] & 1) - 0.5);

      const labels = ["Letter A", "Letter B", "Letter C"] as const;
      const blindMd = [
        `# Stage 1 Three-Arm Blind Review — ${displayEmployerName(job.company)} (${job.title})`,
        "",
        "Compare Letters A, B, and C for personal voice, naturalness, company relevance, and motivation integrity. Mapping, Critique v3.1 scores, and Employer Intelligence provenance are sealed in `sealed-key.json`.",
        "",
        ...arms.flatMap((a, idx) => [`## ${labels[idx]}`, "", ...a.content.paragraphs.map((p) => `${p.text}\n`), idx < 2 ? "---\n" : ""]),
      ].join("\n");

      await writeFile(path.join(outDir, "BLIND_ABC_REVIEW.md"), blindMd, "utf8");
      await writeFile(
        path.join(outDir, "sealed-key.json"),
        JSON.stringify(
          {
            mapping: { A: arms[0].arm, B: arms[1].arm, C: arms[2].arm },
            employerIntelligence: { record: eiRecord, usage: geminiUsage },
            v3_reused: { words: revV3.result.words, score: revV3.result.review.score, categories: revV3.result.review.categories, reviewUsage: revV3.result.usage },
            v31_jd_only: { words: revV31Plain.result.words, score: revV31Plain.result.review.score, categories: revV31Plain.result.review.categories, writerUsage: v31Plain.usage, reviewUsage: revV31Plain.result.usage, proposedMotivations: v31Plain.proposedMotivations },
            v31_with_employer_intel: { words: revV31Ei.result.words, score: revV31Ei.result.review.score, categories: revV31Ei.result.review.categories, writerUsage: v31Ei.usage, reviewUsage: revV31Ei.result.usage, proposedMotivations: v31Ei.proposedMotivations },
          },
          null,
          2,
        ),
        "utf8",
      );
      console.log(JSON.stringify({ ok: true, outDir, blindReviewFile: path.join(outDir, "BLIND_ABC_REVIEW.md") }, null, 2));
      return;
    }

    // Live Stage 1 (4 calls: Writer v2 + Writer v3, both evaluated by Critique v3)
    const makeProvider = defaultMakeProvider();
    const fmt = applicationFormat(evidence.letterPreferences as FormatPreferences, STAGE1_BACKEND_APP_ID);
    const outDir = path.join(process.cwd(), "docs", "cl", "private", `qualification-stage1-${new Date().toISOString().replace(/[:.]/g, "-")}`);
    await mkdir(outDir, { recursive: true });

    const runArm = async (arm: "v2" | "v3") => {
      const gen = await runLetterGeneration({
        evidence,
        job,
        resume: resumeContent,
        options: { tone: "formal", length: "standard", instructions: "" },
        mode: "professional",
        choice: writerChoice,
        makeProvider,
        writer: arm,
        voice: ls.voice,
        employerNotes: ls.employerNotes,
        companyDisplay: ls.display ?? displayEmployerName(job.company),
      });
      if (!gen.ok) throw new Error(`Writer ${arm} failed: ${gen.error}`);

      const content: LetterContent = {
        kind: "cover_letter",
        header: resumeContent.header,
        date: new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }),
        recipient: { company: ls.display ?? displayEmployerName(job.company), lines: [] },
        greeting: "Dear Hiring Team,",
        paragraphs: gen.value.paragraphs.map((p, i) => ({
          id: `p${i + 1}`,
          text: p.text,
          sourceIds: p.sources.map((s) => gen.aliases.toId.get(s.trim().toUpperCase()) ?? s),
          origin: "ai" as const,
        })),
        closing: "Sincerely,",
        signature: resumeContent.header.name,
        tone: "formal",
        length: "standard",
      };

      const rev = await runLetterReview({
        letter: { id: `qual-${arm}`, version: 1, content },
        resume: { id: resumeRow.id, content: resumeContent },
        evidence,
        job,
        mode: "professional",
        choice: reviewChoice,
        makeProvider,
        template: fmt,
        review: "v3",
        voice: ls.voice,
        guard: ls.guard,
      });
      if (!rev.ok) throw new Error(`Critique v3 failed for ${arm}: ${rev.error}`);
      return { arm, content, genUsage: gen.usage, revResult: rev.result };
    };

    const armV2 = await runArm("v2");
    const armV3 = await runArm("v3");

    // Blind A/B assignment
    const v3IsA = (randomBytes(1)[0] & 1) === 1;
    const letterA = v3IsA ? armV3 : armV2;
    const letterB = v3IsA ? armV2 : armV3;

    const blindMd = [
      `# Stage 1 Blind A/B Cover Letter Review — ${displayEmployerName(job.company)} (${job.title})`,
      "",
      "Review both letters for naturalness, personal voice, non-repetition, and credibility. Writer versions and Critique v3 scores are sealed in `sealed-key.json`.",
      "",
      "## Letter A",
      "",
      ...letterA.content.paragraphs.map((p) => `${p.text}\n`),
      "---",
      "",
      "## Letter B",
      "",
      ...letterB.content.paragraphs.map((p) => `${p.text}\n`),
    ].join("\n");

    await writeFile(path.join(outDir, "BLIND_AB_REVIEW.md"), blindMd, "utf8");
    await writeFile(
      path.join(outDir, "sealed-key.json"),
      JSON.stringify(
        {
          mapping: { A: letterA.arm, B: letterB.arm },
          v2: {
            words: armV2.revResult.words,
            critiqueV3Score: armV2.revResult.review.score,
            critiqueV3Categories: armV2.revResult.review.categories,
            writerUsage: armV2.genUsage,
            reviewUsage: armV2.revResult.usage,
          },
          v3: {
            words: armV3.revResult.words,
            critiqueV3Score: armV3.revResult.review.score,
            critiqueV3Categories: armV3.revResult.review.categories,
            writerUsage: armV3.genUsage,
            reviewUsage: armV3.revResult.usage,
          },
        },
        null,
        2,
      ),
      "utf8",
    );

    console.log(JSON.stringify({ ok: true, outDir, blindReviewFile: path.join(outDir, "BLIND_AB_REVIEW.md") }, null, 2));
  } finally {
    await db.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
