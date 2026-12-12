/**
 * M18 Post-Approval Validation & Controlled Efficiency Measurement
 *
 * 1. Verifies the live post-approval evidence bank (72 eligible accomplishments, 8 GitHub-derived).
 * 2. Generates fresh post-approval M18 résumés for Kepler (Aerospace) and Affirm (Backend)
 *    with the fixed `entryFromExperience` project-title rule, recording exact guard findings.
 * 3. Generates a fresh post-approval Affirm CL-B cover letter bound to the new Affirm résumé.
 * 4. Renders PDFs into gitignored `private/m18/post-approval/` AND the external local review folder
 *    `D:\Side Projects\ProRez\deliverables\m18-release-candidate-2026-12-11\post-approval\`.
 * 5. Deterministically measures Lever 5 (compact `structuredPromptLine`) and Lever 1
 *    (task-scoped reviewer context) on the live 72-accomplishment evidence bank.
 */
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getPrisma } from "../lib/db/client";
import { loadEvidence } from "../lib/studio/master";
import { defaultMakeProvider, runLetterGeneration } from "../lib/intelligence/pipeline";
import { directSwitches, runFreshGeneration } from "../lib/intelligence/fresh-generation";
import { independentEvidencePack } from "../lib/intelligence/evidence";
import { interpretJob } from "../lib/intelligence/job";
import { structuredPromptLine } from "../lib/profile/prompt";
import { allowedVerbHint } from "../lib/profile/attribution";
import { guardLetter, guardResume } from "../lib/studio/facts";
import { createChromiumRenderer, inlineFonts } from "../lib/studio/pdf";
import { blocksText, blocksToHtml, letterBlocks, resumeBlocks } from "../lib/studio/render";
import { defaultFormat } from "../lib/studio/format";
import { contentHash, type LetterContent } from "../lib/studio/content";
import { toParagraphs, type JobContext } from "../lib/studio/proposals";
import { readVoiceProfile, voiceBlock } from "../lib/studio/voice-profile";
import type { StructuredEvidence } from "../lib/profile/types";

const db = getPrisma();
const POSTINGS_DIR = path.resolve(process.cwd(), "docs/m16/m16j/private/affirm/postings");
const OUT_DIR = path.resolve(process.cwd(), "docs/m16/m16j/private/m18/post-approval");
const DELIVERABLES_DIR = "D:\\Side Projects\\ProRez\\deliverables\\m18-release-candidate-2026-12-11\\post-approval";
mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(DELIVERABLES_DIR, { recursive: true });

function compactStructuredLine(s: StructuredEvidence | null | undefined): string {
  if (!s) return "";
  const parts: string[] = [`own=${s.ownership}`, `inv=${s.involvement}`, `st=${s.implementationStatus}`];
  const verbs = allowedVerbHint(s.involvement);
  if (verbs) parts.push(`verbs:${verbs}`);
  const metrics = s.metrics.map((m) => (m.qualifier !== "exact" ? `"${m.originalText}"(${m.qualifier})` : `"${m.originalText}"`));
  if (metrics.length) parts.push(`metrics:${metrics.join(";")}`);
  if (s.technologies.length) parts.push(`tech:${s.technologies.map((t) => t.name).join(",")}`);
  if (s.mechanism) parts.push(`mech:${s.mechanism}`);
  if (s.validation) parts.push(`val:${s.validation}`);
  if (s.outcome) parts.push(`out:${s.outcome}`);
  if (s.limitations.length) parts.push(`lim:${s.limitations.join(";")}`);
  return `{${parts.join("|")}}`;
}

async function main() {
  const mr = await db.masterResume.findFirst({ orderBy: { updatedAt: "desc" }, select: { userId: true, letterPreferences: true } });
  if (!mr) throw new Error("No master_resumes row found");
  const evidence = await loadEvidence(db, mr.userId);
  const voiceProfile = readVoiceProfile(mr.letterPreferences);
  const makeProvider = defaultMakeProvider();
  const codexChoice = { provider: "codex" as const, model: "gpt-6.2-sol", effort: "medium" as const, label: "Codex gpt-6.2-sol (medium)" };
  const renderer = () => createChromiumRenderer();
  const fmt = { ...defaultFormat("jakes"), compactProjects: true };

  // 1. Load Kepler job from DB
  const keplerApp = await db.application.findFirst({
    where: { job: { company: { contains: "Kepler", mode: "insensitive" } } },
    orderBy: { createdAt: "desc" },
    include: { job: true },
  });
  if (!keplerApp?.job) throw new Error("Kepler job not found");
  const keplerJob: JobContext = {
    id: keplerApp.job.id,
    postingUrl: keplerApp.job.postingUrl ?? "",
    hash: contentHash({ title: keplerApp.job.title, company: keplerApp.job.company, description: keplerApp.job.description ?? "" }),
    title: keplerApp.job.title,
    company: keplerApp.job.company,
    locations: "Toronto, ON",
    description: keplerApp.job.description ?? "",
    qualifications: keplerApp.job.qualifications,
    responsibilities: keplerApp.job.responsibilities,
  };

  // 2. Load Affirm job from fixture
  const affirmFile = readdirSync(POSTINGS_DIR).find((f) => f.toLowerCase().includes("affirm") && f.endsWith(".json"));
  if (!affirmFile) throw new Error("Affirm posting fixture not found");
  const rawAffirm = JSON.parse(readFileSync(path.join(POSTINGS_DIR, affirmFile), "utf8")) as Record<string, unknown>;
  const affirmJob: JobContext = {
    id: String(rawAffirm.id ?? "affirm"),
    postingUrl: String(rawAffirm.postingUrl ?? ""),
    hash: String(rawAffirm.hash ?? contentHash(rawAffirm)),
    title: String(rawAffirm.title ?? "Software Engineer Intern"),
    company: String(rawAffirm.company ?? "Affirm"),
    locations: String(rawAffirm.locations ?? "Canada"),
    description: String(rawAffirm.description ?? ""),
    qualifications: Array.isArray(rawAffirm.qualifications) ? rawAffirm.qualifications.map(String) : [],
    responsibilities: Array.isArray(rawAffirm.responsibilities) ? rawAffirm.responsibilities.map(String) : [],
  };

  // 3. Measure Lever 5 (compact structuredPromptLine) & Lever 1 (task-scoped reviewer context) deterministically
  const allAccs = evidence.experiences.flatMap((e) => e.accomplishments);
  let verboseStructuredChars = 0;
  let compactStructuredChars = 0;
  for (const a of allAccs) {
    verboseStructuredChars += structuredPromptLine(a.structured).length;
    compactStructuredChars += compactStructuredLine(a.structured).length;
  }
  const affirmInterp = interpretJob(affirmJob);
  const fullPack = independentEvidencePack(evidence, affirmInterp, affirmJob.description);

  // 4. Generate fresh post-approval Kepler & Affirm M18 résumés
  const results: Record<string, unknown> = {
    evidenceHash: evidence.hash,
    totalEligibleAccomplishments: allAccs.length,
    roles: {},
  };

  const r = await createChromiumRenderer();
  const fonts = await inlineFonts("jakes");

  try {
    for (const [slug, job] of [["kepler", keplerJob], ["affirm", affirmJob]] as const) {
      console.log(`\n=== Generating Post-Approval M18 Résumé: ${job.company} ===`);
      const t0 = Date.now();
      const res = await runFreshGeneration({
        evidence,
        job,
        mode: "professional",
        choice: codexChoice,
        makeProvider,
        template: fmt,
        pageLimit: 1,
        renderer,
        fill: { id: `m18-post-${slug}`, min: 0.88, max: 0.97, maxCorrectivePasses: 0 },
        direct: directSwitches("v2", { atsGuidance: true }),
      });
      const durationMs = Date.now() - t0;
      if (!res.ok) throw new Error(`${slug} generation failed: ${res.error}`);

      const guardIssues = guardResume(res.content, evidence);
      const blocking = guardIssues.filter((i) => i.severity === "blocking");
      const warnings = guardIssues.filter((i) => i.severity !== "blocking");

      const pdfName = `${slug}-m18-post-approval.pdf`;
      const html = blocksToHtml(resumeBlocks(res.content, { technologies: fmt.technologies, compactSingleBulletProjects: true }), { title: `${job.company} M18`, kind: "resume", format: fmt, fonts });
      const pdfBuf = await r.render(html);
      writeFileSync(path.join(OUT_DIR, pdfName), pdfBuf);
      copyFileSync(path.join(OUT_DIR, pdfName), path.join(DELIVERABLES_DIR, pdfName));

      const roleReport: Record<string, unknown> = {
        company: job.company,
        title: job.title,
        durationMs,
        inputTokens: res.usage.inputTokens,
        outputTokens: res.usage.outputTokens,
        reasoningTokens: res.usage.reasoningTokens,
        pages: res.pages.final,
        fill: res.pages.fill,
        fillStatus: res.pages.fillStatus,
        hasSummary: Boolean(res.content.summary.text.trim()),
        entries: res.content.entries.map((e) => ({ section: e.section, title: e.title, org: e.organization, bullets: e.bullets.length })),
        blockingGuardIssues: blocking.length,
        blockingDetails: blocking.map((b) => ({ kind: b.kind, message: b.message, location: b.location })),
        warningGuardIssues: warnings.length,
        warningDetails: warnings.map((w) => ({ kind: w.kind, message: w.message, location: w.location })),
      };

      // Measure Lever 1 (task-scoped review context): cited sources only vs full evidence pack
      if (slug === "affirm") {
        const citedIds = new Set(res.content.entries.flatMap((e) => e.bullets.flatMap((b) => b.sourceIds)));
        const citedText = allAccs.filter((a) => citedIds.has(a.id)).map((a) => `${a.text} ${compactStructuredLine(a.structured)}`).join("\n");
        results.efficiencyBenchmark = {
          lever5_compactStructuredLine: {
            accomplishmentsWithStructured: allAccs.filter((a) => a.structured).length,
            verboseChars: verboseStructuredChars,
            compactChars: compactStructuredChars,
            savedChars: verboseStructuredChars - compactStructuredChars,
            reductionPct: Math.round(((verboseStructuredChars - compactStructuredChars) / Math.max(1, verboseStructuredChars)) * 1000) / 10,
            estTokensSavedPerCall: Math.round((verboseStructuredChars - compactStructuredChars) / 4),
          },
          lever1_taskScopedReviewContext: {
            fullEvidencePackChars: fullPack.text.length,
            citedOnlyCompactChars: citedText.length,
            citedSourceCount: citedIds.size,
            totalSourceCount: allAccs.length,
            savedChars: fullPack.text.length - citedText.length,
            reductionPct: Math.round(((fullPack.text.length - citedText.length) / Math.max(1, fullPack.text.length)) * 1000) / 10,
            estTokensSavedPerReviewCall: Math.round((fullPack.text.length - citedText.length) / 4),
          },
        };

        // Generate fresh post-approval Affirm CL-B cover letter bound to the new Affirm résumé
        console.log(`\n=== Generating Post-Approval CL-B Cover Letter: Affirm ===`);
        const tL = Date.now();
        const voiceText = voiceBlock(voiceProfile, { company: job.company, roleFamily: "software", applicationId: null });
        const cl = await runLetterGeneration({
          resume: res.content,
          evidence,
          job,
          options: { tone: "concise", length: "standard", instructions: "" },
          mode: "professional",
          choice: codexChoice,
          makeProvider,
          writer: "v2",
          voice: voiceText,
        });
        const clDurationMs = Date.now() - tL;
        if (!cl.ok) throw new Error(`Affirm CL-B failed: ${cl.error}`);
        const letterContent: LetterContent = {
          kind: "cover_letter",
          header: res.content.header,
          date: "December 11, 2026",
          recipient: { company: job.company, lines: ["Hiring Team"] },
          greeting: `Dear ${job.company} Hiring Team,`,
          paragraphs: toParagraphs(cl.value.paragraphs, cl.aliases).paragraphs,
          closing: "Sincerely,",
          signature: res.content.header.name,
          tone: "concise",
          length: "standard",
          basis: { resumeVersionId: "affirm-m18-post-approval", resumeContentHash: contentHash(res.content) },
        };
        const letterIssues = guardLetter(letterContent, evidence, { title: job.title, company: job.company, text: job.description });
        const lBlocking = letterIssues.filter((i) => i.severity === "blocking");
        const lWarnings = letterIssues.filter((i) => i.severity !== "blocking");

        const letterHtml = blocksToHtml(letterBlocks(letterContent), { title: "Affirm Cover Letter", kind: "cover_letter", format: fmt, fonts });
        const letterPdf = await r.render(letterHtml);
        const clPdfName = "affirm-cl-b-post-approval.pdf";
        writeFileSync(path.join(OUT_DIR, clPdfName), letterPdf);
        copyFileSync(path.join(OUT_DIR, clPdfName), path.join(DELIVERABLES_DIR, clPdfName));
        writeFileSync(path.join(OUT_DIR, "affirm-cl-b-post-approval.txt"), blocksText(letterBlocks(letterContent)));

        roleReport.coverLetter = {
          durationMs: clDurationMs,
          inputTokens: cl.usage.inputTokens,
          outputTokens: cl.usage.outputTokens,
          blockingGuardIssues: lBlocking.length,
          blockingDetails: lBlocking.map((b) => ({ kind: b.kind, message: b.message })),
          warningGuardIssues: lWarnings.length,
          warningDetails: lWarnings.map((w) => ({ kind: w.kind, message: w.message })),
          paragraphCount: letterContent.paragraphs.length,
          wordCount: blocksText(letterBlocks(letterContent)).split(/\s+/).length,
        };
      }

      (results.roles as Record<string, unknown>)[slug] = roleReport;
    }
  } finally {
    await r.close();
  }

  writeFileSync(path.join(OUT_DIR, "summary.json"), JSON.stringify(results, null, 2));
  console.log("\n=== POST-APPROVAL VALIDATION SUMMARY ===");
  console.log(JSON.stringify(results, null, 2));
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => db.$disconnect());
