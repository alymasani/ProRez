/**
 * M18 Live CL-B Cover Letter Validation (Kepler Communications).
 * Uses the owner's confirmed Dec 9 Personal Voice Profile v1.0 (in memory, 0 prod writes, 0 invented motivations)
 * and runs CL-B (`letter-generate-v2` + `cover-letter-writer-v2` + `letter-claims.ts` guard + `letter-review-v2`)
 * via Codex `gpt-6.2-sol` (medium), saving the actual cover letter text, PDF, and review to gitignored
 * `apps/web/docs/m16/m16j/private/m18/clb-exp/`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getPrisma } from "../lib/db/client";
import { loadEvidence } from "../lib/studio/master";
import { defaultMakeProvider, runLetterGeneration, runLetterReview } from "../lib/intelligence/pipeline";
import { createChromiumRenderer, inlineFonts } from "../lib/studio/pdf";
import { blocksToHtml, letterBlocks } from "../lib/studio/render";
import { defaultFormat } from "../lib/studio/format";
import { contentHash, resumeContentSchema, type LetterContent } from "../lib/studio/content";
import { toParagraphs, type JobContext } from "../lib/studio/proposals";
import { voiceBlock, voiceProfileSchema, type VoiceProfile } from "../lib/studio/voice-profile";

const db = getPrisma();
const OUT_DIR = path.resolve(process.cwd(), "docs/m16/m16j/private/m18/clb-exp");
mkdirSync(OUT_DIR, { recursive: true });

/** Owner-confirmed Personal Voice Profile v1.0 (Dec 9, 2026) — zero invented motivations. */
const CONFIRMED_VOICE_PROFILE_V1: VoiceProfile = voiceProfileSchema.parse({
  version: 1,
  items: [
    {
      id: "vp-int-1",
      kind: "interest",
      text: "Enjoys getting into the technical weeds of difficult engineering problems and understanding root causes and underlying engineering mechanisms.",
      status: "owner_confirmed",
      scope: "reusable",
      scopeKey: null,
      evidenceIds: [],
      source: "Personal Voice Profile v1.0 (2026-12-09)",
      updatedAt: "2026-12-09",
    },
    {
      id: "vp-mot-1",
      kind: "motivation",
      text: "Finds satisfaction in persisting through unsuccessful attempts until discovering a working technical breakthrough.",
      status: "owner_confirmed",
      scope: "reusable",
      scopeKey: null,
      evidenceIds: [],
      source: "Personal Voice Profile v1.0 (2026-12-09)",
      updatedAt: "2026-12-09",
    },
    {
      id: "vp-goal-1",
      kind: "goal",
      text: "Aspires to become a versatile, adaptable software engineer across complex technical domains.",
      status: "owner_confirmed",
      scope: "reusable",
      scopeKey: null,
      evidenceIds: [],
      source: "Personal Voice Profile v1.0 (2026-12-09)",
      updatedAt: "2026-12-09",
    },
    {
      id: "vp-id-1",
      kind: "identity",
      text: "Brings problem narrowing, rapid learning, dedication, and strong intrinsic motivation to engineering work.",
      status: "owner_confirmed",
      scope: "reusable",
      scopeKey: null,
      evidenceIds: [],
      source: "Personal Voice Profile v1.0 (2026-12-09)",
      updatedAt: "2026-12-09",
    },
  ],
  style: {
    formality: "balanced",
    technicalDetail: "deep",
    directness: "direct",
    sentenceStyle: "Reflective, technically curious, direct, and cause-and-effect-oriented.",
    vocabulary: "Precise engineering mechanisms and concrete outcomes; no filler or flattery.",
    openingStyle: "Lead with concrete technical substance or problem-solving perspective; never a formulaic 'For the <role> at <company>' opener.",
    closingStyle: "Concise, grounded, and direct.",
    dislikedPhrases: [],
    aiMention: "natural",
  },
  samples: [],
});

async function main() {
  const app = await db.application.findFirst({
    where: { job: { company: { contains: "Kepler", mode: "insensitive" } } },
    include: { job: { include: { locations: true, descriptionSnapshots: { orderBy: { capturedAt: "desc" }, take: 1 } } } },
  });
  if (!app?.userId) throw new Error("Kepler application not found");
  const v1Row = await db.resumeArtifact.findFirst({ where: { applicationId: app.id, version: "1" } });
  if (!v1Row) throw new Error("Kepler V1 not found");
  const v1 = resumeContentSchema.parse(v1Row.content);

  const evidence = await loadEvidence(db, app.userId);
  const snap = app.job.descriptionSnapshots[0];
  const job: JobContext = {
    id: app.job.id,
    postingUrl: "",
    hash: snap?.contentHash ?? contentHash({ title: app.job.title, company: app.job.company, desc: app.job.description }),
    title: app.job.title,
    company: app.job.company,
    locations: app.job.locations.map((l) => [l.city, l.province].filter(Boolean).join(", ")).join("; ") || "Toronto, ON",
    description: snap?.content ?? app.job.description ?? "",
    qualifications: [],
    responsibilities: [],
  };

  const voiceText = voiceBlock(CONFIRMED_VOICE_PROFILE_V1, { company: job.company, roleFamily: "embedded", applicationId: app.id });
  const vpHash = contentHash(CONFIRMED_VOICE_PROFILE_V1);
  console.log(`Loaded Kepler CL-B experiment: voiceProfileHash=${vpHash.slice(0, 12)}`);

  const choice = { provider: "codex" as const, model: "gpt-6.2-sol", effort: "medium" as const, label: "Codex gpt-6.2-sol (medium)" };
  const makeProvider = defaultMakeProvider();

  // 1. Live CL-B Cover Letter Generation
  const gen = await runLetterGeneration({
    evidence,
    job,
    resume: v1,
    options: { tone: "concise", length: "standard", instructions: "" },
    mode: "professional",
    choice,
    makeProvider,
    writer: "v2",
    voice: voiceText,
  });
  if (!gen.ok) throw new Error(`CL-B generation failed: ${gen.error}`);

  const letter: LetterContent = {
    kind: "cover_letter",
    header: v1.header,
    date: "December 11, 2026",
    recipient: { company: "Kepler Communications", lines: ["Hiring Team", "Toronto, ON"] },
    greeting: "Dear Kepler Communications Hiring Team,",
    paragraphs: toParagraphs(gen.value.paragraphs, gen.aliases).paragraphs,
    closing: "Sincerely,",
    signature: v1.header.name,
    tone: "concise",
    length: "standard",
    basis: { resumeVersionId: v1Row.id, resumeContentHash: contentHash(v1) },
  };

  // 2. Live CL-B Cover Letter Review (letter-review-v2 + letter-claims.ts guard)
  const renderer = () => createChromiumRenderer();
  const rev = await runLetterReview({
    letter: { id: "clb-kepler-exp", version: 1, content: letter },
    resume: { id: v1Row.id, content: v1 },
    evidence,
    job,
    mode: "professional",
    choice,
    makeProvider,
    template: defaultFormat("jakes"),
    renderer,
    review: "v2",
    voice: voiceText,
  });
  if (!rev.ok) throw new Error(`CL-B review failed: ${rev.error}`);

  // 3. Render actual PDF
  const r = await createChromiumRenderer();
  try {
    const fonts = await inlineFonts("jakes");
    const html = blocksToHtml(letterBlocks(letter), { title: "Kepler Cover Letter (CL-B)", kind: "cover_letter", template: "jakes", fonts });
    const pdf = await r.render(html);
    writeFileSync(path.join(OUT_DIR, "kepler-clb.pdf"), pdf);
  } finally {
    await r.close();
  }

  const out = {
    voiceProfileHash: vpHash,
    promptVersion: gen.promptVersion,
    generationUsage: gen.usage,
    reviewUsage: rev.result.usage,
    words: rev.result.words,
    pages: rev.result.pages,
    factual: rev.result.factual,
    reviewScore: rev.result.review.score,
    reviewCategories: rev.result.review.categories,
    recommendationsCount: rev.result.recommendations.length,
    paragraphs: letter.paragraphs.map((p) => ({ text: p.text, sources: p.sourceIds })),
  };
  writeFileSync(path.join(OUT_DIR, "kepler-clb-summary.json"), JSON.stringify(out, null, 2));
  console.log("M18_CLB_SUMMARY:", JSON.stringify({
    voiceProfileHash: out.voiceProfileHash.slice(0, 12),
    words: out.words,
    pages: out.pages,
    factual: out.factual,
    reviewScore: out.reviewScore,
    genTokens: `${gen.usage.inputTokens}/${gen.usage.outputTokens} (${Math.round(gen.usage.durationMs / 1000)}s)`,
    revTokens: `${rev.result.usage.inputTokens}/${rev.result.usage.outputTokens} (${Math.round(rev.result.usage.durationMs / 1000)}s)`,
    paragraphs: letter.paragraphs.map((p) => p.text),
  }, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
