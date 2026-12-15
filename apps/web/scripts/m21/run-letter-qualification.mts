/**
 * Staged Cover Letter Qualification Benchmark (Stage 1 = 4 calls, Stage 2 = 8 calls).
 *
 * Strictly DRY-RUN by default (0 AI calls). Live execution requires an explicit owner-authorized flag:
 *   --authorize-stage1   Runs Stage 1 only (1 Backend role: Writer v2 vs Writer v3, both scored by Critique v3 = 4 calls).
 *   --authorize-stage2   Runs Stage 2 only (1 ML/Data + 1 Embedded role: Writer v2 vs Writer v3, scored by Critique v3 = 8 calls).
 *
 * Outputs anonymized A/B letters for owner blind review under git-ignored `docs/cl/private/qualification-stage<N>/`,
 * with a separate sealed key file mapping A/B -> v2/v3 + Critique v3 scores + exact token/latency telemetry.
 * Never modifies production env flags or defaults (`PROREZ_LETTER_WRITER` / `PROREZ_LETTER_REVIEW` stay on `v2`).
 */
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { getPrisma } from "../../lib/db/client";
import { loadEvidence } from "../../lib/studio/master";
import { loadJobContext } from "../../lib/studio/service";
import { letterSettings } from "../../lib/studio/letter-settings";
import { applicationFormat, type FormatPreferences } from "../../lib/studio/format";
import { defaultMakeProvider, runLetterGeneration, runLetterReview } from "../../lib/intelligence/pipeline";
import { intelConfigFromEnv, modelFor } from "../../lib/intelligence/config";
import type { LetterContent, ResumeContent } from "../../lib/studio/content";
import { displayEmployerName } from "../../lib/jobs/employer-display";

const STAGE1_BACKEND_JOB_ID = "job-cdcfa74f-684f-43d3-8fdb-2609d8c5f1c9"; // Affirm — Software Engineer I, Backend
const STAGE1_BACKEND_APP_ID = "app-3f1c1354-b065-41c1-aabf-e2b635e1daf8";
const STAGE1_BACKEND_RESUME_ID = "res-525368eb-40ab-431e-b55a-51ecd2e5e79d"; // Affirm Résumé v6 (Jake's)

async function main() {
  const args = new Set(process.argv.slice(2));
  const runStage1 = args.has("--authorize-stage1");
  const runStage2 = args.has("--authorize-stage2");
  const dryRun = !runStage1 && !runStage2;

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

    const summary = {
      mode: dryRun ? "DRY_RUN (0 AI calls)" : runStage1 ? "LIVE_STAGE_1 (4 AI calls)" : "LIVE_STAGE_2 (8 AI calls)",
      stage1Target: {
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
        voiceBlockChars: ls.voice.length,
        estimatedCalls: 4,
        estimatedTokens: { input: 92_000, output: 7_000 },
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
