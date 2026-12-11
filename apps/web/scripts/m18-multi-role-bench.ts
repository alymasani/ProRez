/**
 * M18 Multi-Role Live Quality Convergence Benchmark:
 *   Roles: Affirm (Backend), GDMSI (Embedded), Rivian–VW (Data)
 *   Arms per role (identical evidence snapshot from production):
 *     1. Direct V2.1 (baseline, Codex gpt-6.2-sol medium)
 *     2. M18 Stabilized (ATS-informed + Reserves + Compact Projects + ParaGuardian Engineering Experience, Codex gpt-6.2-sol medium)
 *     3. Manual Frontier Baseline (Claude Code sonnet prompted directly with equivalent evidence + JD)
 *   Plus:
 *     - Blinded, position-swapped full-text evaluation (Forward A=DirectV2.1, B=M18; Swapped A=M18, B=DirectV2.1)
 *     - Live CL-B cover letter generation on Affirm & GDMSI using persisted Personal Voice Profile v1.0
 *
 * Artifacts saved to gitignored `apps/web/docs/m16/m16j/private/m18/multi-role/` (zero PII committed).
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { getPrisma } from "../lib/db/client";
import { loadEvidence } from "../lib/studio/master";
import { defaultMakeProvider, runLetterGeneration } from "../lib/intelligence/pipeline";
import { directSwitches, runFreshGeneration } from "../lib/intelligence/fresh-generation";
import { compareResumeEvidence } from "../lib/intelligence/evidence-ledger";
import { createChromiumRenderer, inlineFonts } from "../lib/studio/pdf";
import { blocksText, blocksToHtml, letterBlocks, resumeBlocks } from "../lib/studio/render";
import { defaultFormat } from "../lib/studio/format";
import { contentHash, type LetterContent } from "../lib/studio/content";
import { toParagraphs, type JobContext } from "../lib/studio/proposals";
import { readVoiceProfile, voiceBlock } from "../lib/studio/voice-profile";

const db = getPrisma();
const POSTINGS_DIR = path.resolve(process.cwd(), "docs/m16/m16j/private/affirm/postings");
const OUT_DIR = path.resolve(process.cwd(), "docs/m16/m16j/private/m18/multi-role");
mkdirSync(OUT_DIR, { recursive: true });

const judgeSchema = z.object({
  winner: z.enum(["A", "B", "tie"]),
  hmA: z.number().min(0).max(100),
  hmB: z.number().min(0).max(100),
  atsA: z.number().min(0).max(100),
  atsB: z.number().min(0).max(100),
  rationale: z.string().max(600),
});

const manualSchema = z.object({
  resumeMarkdown: z.string().min(200).max(8000),
  notes: z.string().max(400),
});

async function main() {
  const mr = await db.masterResume.findFirst({ orderBy: { updatedAt: "desc" }, select: { userId: true, letterPreferences: true } });
  if (!mr) throw new Error("No master_resumes row found");
  const evidence = await loadEvidence(db, mr.userId);
  const voiceProfile = readVoiceProfile(mr.letterPreferences);
  const makeProvider = defaultMakeProvider();
  const codexChoice = { provider: "codex" as const, model: "gpt-6.2-sol", effort: "medium" as const, label: "Codex gpt-6.2-sol (medium)" };
  const claudeJudge = makeProvider({ provider: "claude-code", model: "sonnet", effort: "medium", label: "Claude Sonnet" });
  const renderer = () => createChromiumRenderer();

  const postingFiles = readdirSync(POSTINGS_DIR).filter((f) => f.endsWith(".json")).slice(0, 3);
  const results: Record<string, unknown>[] = [];

  for (const file of postingFiles) {
    const raw = JSON.parse(readFileSync(path.join(POSTINGS_DIR, file), "utf8")) as Record<string, unknown>;
    const slug = file.replace(/\.json$/, "");
    const job: JobContext = {
      id: String(raw.id ?? slug),
      postingUrl: String(raw.postingUrl ?? ""),
      hash: String(raw.hash ?? contentHash(raw)),
      title: String(raw.title ?? slug),
      company: String(raw.company ?? slug),
      locations: String(raw.locations ?? "Canada"),
      description: String(raw.description ?? ""),
      qualifications: Array.isArray(raw.qualifications) ? raw.qualifications.map(String) : [],
      responsibilities: Array.isArray(raw.responsibilities) ? raw.responsibilities.map(String) : [],
    };
    console.log(`\n=== Running Multi-Role Benchmark: ${job.company} — ${job.title} ===`);

    // Arm 1: Direct V2.1 baseline
    const fmtBase = defaultFormat("jakes");
    const v21 = await runFreshGeneration({
      evidence, job, mode: "professional", choice: codexChoice, makeProvider, template: fmtBase, pageLimit: 1, renderer,
      fill: { id: "v21", min: 0.85, max: 0.97, maxCorrectivePasses: 0 },
      atsContext: null,
      direct: directSwitches("v2", { atsGuidance: false }),
    });
    if (!v21.ok) throw new Error(`Direct V2.1 failed for ${slug}: ${v21.error}`);

    // Arm 2: M18 Stabilized (ATS-informed + Reserves + Compact Projects + ParaGuardian Engineering Experience)
    const fmtM18 = { ...defaultFormat("jakes"), compactProjects: true };
    const m18 = await runFreshGeneration({
      evidence, job, mode: "professional", choice: codexChoice, makeProvider, template: fmtM18, pageLimit: 1, renderer,
      fill: { id: "m18", min: 0.88, max: 0.97, maxCorrectivePasses: 0 },
      atsContext: null,
      direct: directSwitches("v2", { atsGuidance: true }),
    });
    if (!m18.ok) throw new Error(`M18 failed for ${slug}: ${m18.error}`);

    // Render both PDFs
    const r = await createChromiumRenderer();
    try {
      const fonts = await inlineFonts("jakes");
      writeFileSync(path.join(OUT_DIR, `${slug}-v21.pdf`), await r.render(blocksToHtml(resumeBlocks(v21.content), { title: `${slug} V2.1`, kind: "resume", format: fmtBase, fonts })));
      writeFileSync(path.join(OUT_DIR, `${slug}-m18.pdf`), await r.render(blocksToHtml(resumeBlocks(m18.content, { compactSingleBulletProjects: true }), { title: `${slug} M18`, kind: "resume", format: fmtM18, fonts })));
    } finally {
      await r.close();
    }

    // Blinded Position-Swapped Full-Text Evaluation (Claude Code sonnet)
    const textV21 = blocksText(resumeBlocks(v21.content));
    const textM18 = blocksText(resumeBlocks(m18.content, { compactSingleBulletProjects: true }));
    const judgePair = async (docA: string, docB: string) => claudeJudge.generate({
      system: "You are an independent senior engineering hiring manager conducting a blinded pairwise résumé evaluation. Score both hiring-manager technical depth and ATS readiness (0-100). Be strict about truthfulness.",
      prompt: `Role: ${job.title} at ${job.company}\n\n<job_description>\n${job.description.slice(0, 5000)}\n</job_description>\n\n<document_A>\n${docA}\n</document_A>\n\n<document_B>\n${docB}\n</document_B>\n\nReturn JSON matching the schema.`,
      schema: judgeSchema,
    });
    const fwd = await judgePair(textV21, textM18);
    const swp = await judgePair(textM18, textV21);

    // Arm 3: Manual Frontier-Model Baseline (Claude Code sonnet prompted directly with equivalent evidence)
    let manualJudge: unknown = null;
    if (results.length === 0) {
      const manualEv = evidence.experiences.filter((x) => x.source !== "project_builder").map((x) => `${x.title} (${x.organization ?? ""}): ${x.accomplishments.filter((a) => !a.archived && a.verification !== "unverified").map((a) => a.text).join(" | ")}`).join("\n");
      const manual = await claudeJudge.generate({
        system: "You are an expert technical résumé writer manually tailoring a 1-page résumé from the candidate's verified evidence. Never invent facts, metrics, or skills.",
        prompt: `Write a tailored 1-page engineering résumé in markdown for ${job.title} at ${job.company}.\n\n<job_description>\n${job.description.slice(0, 4500)}\n</job_description>\n\n<candidate_evidence>\n${manualEv.slice(0, 12000)}\n</candidate_evidence>\n\nReturn JSON matching the schema.`,
        schema: manualSchema,
      });
      if (manual.ok) {
        writeFileSync(path.join(OUT_DIR, `${slug}-manual-claude.md`), manual.value.resumeMarkdown);
        const codexJudge = makeProvider(codexChoice);
        const vsManual = await codexJudge.generate({
          system: "You are an independent senior engineering hiring manager comparing two tailored 1-page résumés (A = Automated System, B = Manual Frontier Tailoring). Be strictly impartial.",
          prompt: `Role: ${job.title} at ${job.company}\n\n<job_description>\n${job.description.slice(0, 4500)}\n</job_description>\n\n<document_A>\n${textM18}\n</document_A>\n\n<document_B>\n${manual.value.resumeMarkdown}\n</document_B>\n\nReturn JSON matching the schema.`,
          schema: judgeSchema,
        });
        manualJudge = vsManual.ok ? vsManual.value : { error: vsManual.error };
      }
    }

    // Live CL-B Cover Letter (first 2 roles) using persisted Voice Profile v1.0
    let clbSummary: unknown = null;
    if (results.length < 2) {
      const voiceText = voiceBlock(voiceProfile, { company: job.company, roleFamily: "software", applicationId: null });
      const lg = await runLetterGeneration({
        evidence, job, resume: m18.content,
        options: { tone: "concise", length: "standard", instructions: "" },
        mode: "professional", choice: codexChoice, makeProvider, writer: "v2", voice: voiceText,
      });
      if (lg.ok) {
        const letter: LetterContent = {
          kind: "cover_letter", header: m18.content.header, date: "December 11, 2026",
          recipient: { company: job.company, lines: ["Hiring Team"] },
          greeting: `Dear ${job.company} Hiring Team,`,
          paragraphs: toParagraphs(lg.value.paragraphs, lg.aliases).paragraphs,
          closing: "Sincerely,", signature: m18.content.header.name,
          tone: "concise", length: "standard",
          basis: { resumeVersionId: `${slug}-m18`, resumeContentHash: contentHash(m18.content) },
        };
        const r2 = await createChromiumRenderer();
        try {
          const fonts = await inlineFonts("jakes");
          writeFileSync(path.join(OUT_DIR, `${slug}-clb.pdf`), await r2.render(blocksToHtml(letterBlocks(letter), { title: `${slug} CL-B`, kind: "cover_letter", template: "jakes", fonts })));
        } finally {
          await r2.close();
        }
        clbSummary = {
          durationMs: lg.usage.durationMs,
          tokens: `${lg.usage.inputTokens}/${lg.usage.outputTokens}`,
          paragraphs: letter.paragraphs.map((p) => p.text),
        };
      }
    }

    const ledger = compareResumeEvidence(v21.content, m18.content);
    results.push({
      role: `${job.company} — ${job.title}`,
      slug,
      v21: { fill: v21.pages.fill, pages: v21.pages.final, blocking: v21.blockingIssues.length, durationMs: v21.usage.durationMs, tokens: `${v21.usage.inputTokens}/${v21.usage.outputTokens}`, entries: v21.content.entries.map((e) => `${e.section}:${e.title}(${e.bullets.length})`) },
      m18: { fill: m18.pages.fill, pages: m18.pages.final, condensed: m18.pages.condensed, blocking: m18.blockingIssues.length, durationMs: m18.usage.durationMs, tokens: `${m18.usage.inputTokens}/${m18.usage.outputTokens}`, entries: m18.content.entries.map((e) => `${e.section}:${e.title}(${e.bullets.length})`) },
      preservation: { materialLoss: ledger.materialLoss, unexplained: ledger.unexplainedMaterialLoss, highValueLosses: ledger.highValueLosses.length },
      judgeForward_A_v21_B_m18: fwd.ok ? fwd.value : { error: fwd.error },
      judgeSwapped_A_m18_B_v21: swp.ok ? swp.value : { error: swp.error },
      manualVsM18_A_m18_B_manualClaude: manualJudge,
      clbLetter: clbSummary,
    });
  }

  writeFileSync(path.join(OUT_DIR, "multi-role-summary.json"), JSON.stringify(results, null, 2));
  console.log("MULTI_ROLE_SUMMARY:", JSON.stringify(results, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
