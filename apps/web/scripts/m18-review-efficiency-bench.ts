/**
 * M18 Section 2 — Controlled Task-Scoped Review Context Efficiency Benchmark
 *
 * Compares Hiring-Manager critique on the same Affirm résumé + live 72-accomplishment evidence bank:
 *   Arm A (Baseline): Full verbose evidence pack (all 72 accomplishments)
 *   Arm B (Task-Scoped):
 *     1. Full cited evidence (compact serialization with ownership & factual limitations)
 *     2. Compact inventory of top relevant omitted accomplishments
 *     3. Supported requirements missing from the current document
 *
 * Measures actual provider-reported inputTokens, outputTokens, reasoningTokens, latencyMs, and critique quality.
 * Does NOT modify production configuration or activate changes automatically.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { getPrisma } from "../lib/db/client";
import { loadEvidence } from "../lib/studio/master";
import { defaultMakeProvider } from "../lib/intelligence/pipeline";
import { independentEvidencePack, scoreAccomplishmentForJob } from "../lib/intelligence/evidence";
import { interpretJob } from "../lib/intelligence/job";
import { allowedVerbHint } from "../lib/profile/attribution";
import { contentHash } from "../lib/studio/content";
import type { JobContext } from "../lib/studio/proposals";
import type { StructuredEvidence } from "../lib/profile/types";

const db = getPrisma();
const POSTINGS_DIR = path.resolve(process.cwd(), "docs/m16/m16j/private/affirm/postings");
const OUT_DIR = path.resolve(process.cwd(), "docs/m16/m16j/private/m18/efficiency");
mkdirSync(OUT_DIR, { recursive: true });

function compactStructured(s: StructuredEvidence | null | undefined): string {
  if (!s) return "";
  const parts: string[] = [`own=${s.ownership}`, `inv=${s.involvement}`, `st=${s.implementationStatus}`];
  const verbs = allowedVerbHint(s.involvement);
  if (verbs) parts.push(`verbs:${verbs}`);
  if (s.metrics.length) parts.push(`metrics:${s.metrics.map((m) => (m.qualifier !== "exact" ? `"${m.originalText}"(${m.qualifier})` : `"${m.originalText}"`)).join(";")}`);
  if (s.technologies.length) parts.push(`tech:${s.technologies.map((t) => t.name).join(",")}`);
  if (s.mechanism) parts.push(`mech:${s.mechanism}`);
  if (s.limitations.length) parts.push(`lim:${s.limitations.join(";")}`);
  return `{${parts.join("|")}}`;
}

const critiqueSchema = z.object({
  overallScore: z.number().min(0).max(100),
  strengths: z.array(z.string().max(240)).max(5),
  weaknesses: z.array(z.string().max(240)).max(5),
  missingEvidenceRecommendations: z.array(z.string().max(240)).max(5),
  ownershipOrFactualFlags: z.array(z.string().max(240)).max(5),
});

async function main() {
  const mr = await db.masterResume.findFirst({ orderBy: { updatedAt: "desc" }, select: { userId: true } });
  if (!mr) throw new Error("No master_resumes row found");
  const evidence = await loadEvidence(db, mr.userId);

  const affirmFile = readdirSync(POSTINGS_DIR).find((f) => f.toLowerCase().includes("affirm") && f.endsWith(".json"));
  if (!affirmFile) throw new Error("Affirm posting fixture not found");
  const rawAffirm = JSON.parse(readFileSync(path.join(POSTINGS_DIR, affirmFile), "utf8")) as Record<string, unknown>;
  const job: JobContext = {
    id: String(rawAffirm.id ?? "affirm"),
    postingUrl: String(rawAffirm.postingUrl ?? ""),
    hash: String(rawAffirm.hash ?? contentHash(rawAffirm)),
    title: String(rawAffirm.title ?? "Software Engineer I, Backend"),
    company: String(rawAffirm.company ?? "Affirm"),
    locations: String(rawAffirm.locations ?? "Canada"),
    description: String(rawAffirm.description ?? ""),
    qualifications: Array.isArray(rawAffirm.qualifications) ? rawAffirm.qualifications.map(String) : [],
    responsibilities: Array.isArray(rawAffirm.responsibilities) ? rawAffirm.responsibilities.map(String) : [],
  };

  // Load post-approval Affirm résumé summary to build realistic cited vs omitted split
  const interp = interpretJob(job);
  const fullPack = independentEvidencePack(evidence, interp, job.description);
  const jobWords = new Set((job.description.toLowerCase().match(/[a-z][a-z0-9+#.-]{2,}/g) ?? []));

  // Rank all 72 eligible accomplishments for Affirm; treat top 16 as "cited in current résumé", next 12 as "relevant omitted inventory"
  const rankedAccs = evidence.experiences
    .filter((x) => x.source !== "project_builder")
    .flatMap((x) =>
      x.accomplishments
        .filter((a) => !a.archived && a.verification !== "unverified")
        .map((a) => ({ exp: x, acc: a, score: scoreAccomplishmentForJob(a, x, interp, jobWords) })),
    )
    .sort((a, b) => b.score - a.score);

  const cited = rankedAccs.slice(0, 16);
  const omittedRelevant = rankedAccs.slice(16, 28);
  const resumeText = cited.map((c) => `[${c.exp.title} | ${c.exp.organization ?? ""}] - ${c.acc.text}`).join("\n");

  const citedBlock = cited
    .map((c, i) => `C${i + 1} (${c.exp.title}): ${c.acc.text} ${compactStructured(c.acc.structured)}`)
    .join("\n");
  const omittedBlock = omittedRelevant
    .map((o, i) => `O${i + 1} (${o.exp.title} | own=${o.acc.structured?.ownership ?? "owner_confirmed"} | st=${o.acc.structured?.implementationStatus ?? "implemented"}): ${o.acc.text.slice(0, 180)}`)
    .join("\n");
  const missingReqs = interp.requirements
    .filter((r) => !r.negated && r.importance === "required")
    .map((r) => r.text)
    .slice(0, 10)
    .join("; ");

  const scopedContext = [
    "=== CITED EVIDENCE (FULL FACTS, OWNERSHIP & LIMITATIONS) ===",
    citedBlock,
    "\n=== RELEVANT OMITTED ACCOMPLISHMENTS (CANDIDATE HAS THESE IN MASTER RECORD) ===",
    omittedBlock,
    "\n=== REQUIRED JOB COMPETENCIES TO CHECK ===",
    missingReqs || "(see JD)",
  ].join("\n");

  const makeProvider = defaultMakeProvider();
  const provider = makeProvider({ provider: "codex", model: "gpt-6.2-sol", effort: "medium", label: "Codex gpt-6.2-sol (medium)" });
  const system = "You are a senior backend engineering hiring manager critiquing a candidate's tailored résumé against the job description and their verified master evidence. Identify strengths, weaknesses, high-value omitted evidence worth adding, and any ownership/factual concerns.";

  console.log(`Arm A full evidence chars: ${fullPack.text.length} | Arm B task-scoped chars: ${scopedContext.length}`);

  const tA = Date.now();
  const armA = await provider.generate({
    system,
    prompt: `Role: ${job.title} at ${job.company}\n\n<job_description>\n${job.description.slice(0, 4500)}\n</job_description>\n\n<current_resume>\n${resumeText}\n</current_resume>\n\n<candidate_evidence>\n${fullPack.text}\n</candidate_evidence>\n\nReturn strict JSON.`,
    schema: critiqueSchema,
  });
  const durA = Date.now() - tA;

  const tB = Date.now();
  const armB = await provider.generate({
    system,
    prompt: `Role: ${job.title} at ${job.company}\n\n<job_description>\n${job.description.slice(0, 4500)}\n</job_description>\n\n<current_resume>\n${resumeText}\n</current_resume>\n\n<task_scoped_evidence>\n${scopedContext}\n</task_scoped_evidence>\n\nReturn strict JSON.`,
    schema: critiqueSchema,
  });
  const durB = Date.now() - tB;

  const report = {
    evidenceHash: evidence.hash,
    totalEligibleAccomplishments: rankedAccs.length,
    promptChars: {
      armA_full: fullPack.text.length,
      armB_scopedWithOmitted: scopedContext.length,
      reductionPct: Math.round(((fullPack.text.length - scopedContext.length) / fullPack.text.length) * 1000) / 10,
    },
    armA_full: armA.ok
      ? { durationMs: durA, inputTokens: armA.usage.inputTokens, outputTokens: armA.usage.outputTokens, reasoningTokens: armA.usage.reasoningTokens, value: armA.value }
      : { error: armA.error },
    armB_scopedWithOmitted: armB.ok
      ? { durationMs: durB, inputTokens: armB.usage.inputTokens, outputTokens: armB.usage.outputTokens, reasoningTokens: armB.usage.reasoningTokens, value: armB.value }
      : { error: armB.error },
  };

  writeFileSync(path.join(OUT_DIR, "hm-review-ab.json"), JSON.stringify(report, null, 2));
  console.log("=== HM REVIEW EFFICIENCY A/B REPORT ===");
  console.log(JSON.stringify(report, null, 2));
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => db.$disconnect());
