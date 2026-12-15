/**
 * Offline Cover Letter Authenticity Benchmark (0 AI calls).
 *
 * Measures the four failure modes identified in `docs/cl/COVER_LETTER_AUTHENTICITY_AUDIT.md`
 * that existing deterministic guards (`letterStyleChecks`) miss:
 * 1. Forced introspection ("I find satisfaction in...", "I enjoy tracing...")
 * 2. Manufactured employer bridges ("Those distinctions are relevant to X's backend work because...")
 * 3. Verbatim Voice Profile parroting (high n-gram overlap with `<voice_profile>` trait text)
 * 4. High résumé-bullet overlap (restating résumé bullets instead of adding context)
 */
import { describe, expect, it } from "vitest";
import { letterStyleChecks } from "./letter-style";
import { LETTER_RUBRIC_V3, LETTER_VERSIONS, letterReviewFromEnv, letterWriterFromEnv } from "./config";
import { letterScore } from "./letter";
import { LETTER_GENERATE_SYSTEM_V3, LETTER_REVIEW_SYSTEM_V3, letterReviewPromptV3 } from "./prompts";
import { cacheKey } from "./cache";
import { emptyVoiceProfile, readVoiceProfile, voiceBlock } from "../studio/voice-profile";
import type { LetterContent } from "../studio/content";

interface AuthenticitySignal {
  forcedIntrospection: string[];
  manufacturedBridges: string[];
  voiceParrotingOverlap: number;
  resumeRestatementOverlap: number;
  naturalnessPenalty: number;
}

const FORCED_INTROSPECTION_RE =
  /\b(i find satisfaction in|i enjoy tracing|i thrive on|the debugging result mattered to me because|i am driven by|what excites me most is)\b/gi;

const MANUFACTURED_BRIDGE_RE =
  /\b(those distinctions are relevant to|this is directly relevant to|i want to bring that approach to|i would bring that same|that is a question i would bring to)\b/gi;

function tokenTrigrams(text: string): Set<string> {
  const words = text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
  const out = new Set<string>();
  for (let i = 0; i + 2 < words.length; i++) out.add(`${words[i]} ${words[i + 1]} ${words[i + 2]}`);
  return out;
}

function overlapRatio(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let hit = 0;
  for (const x of a) if (b.has(x)) hit += 1;
  return hit / Math.min(a.size, b.size);
}

function evaluateAuthenticitySignals(
  letterText: string,
  voiceProfileTexts: string[],
  resumeBullets: string[],
): AuthenticitySignal {
  const forcedIntrospection = [...letterText.matchAll(FORCED_INTROSPECTION_RE)].map((m) => m[0]);
  const manufacturedBridges = [...letterText.matchAll(MANUFACTURED_BRIDGE_RE)].map((m) => m[0]);
  const letterTri = tokenTrigrams(letterText);
  const voiceParrotingOverlap = Math.max(0, ...voiceProfileTexts.map((v) => overlapRatio(letterTri, tokenTrigrams(v))));
  const resumeRestatementOverlap = Math.max(0, ...resumeBullets.map((b) => overlapRatio(letterTri, tokenTrigrams(b))));
  const naturalnessPenalty =
    forcedIntrospection.length * 15 +
    manufacturedBridges.length * 15 +
    (voiceParrotingOverlap >= 0.2 ? 20 : 0) +
    (resumeRestatementOverlap >= 0.35 ? 15 : 0);

  return {
    forcedIntrospection,
    manufacturedBridges,
    voiceParrotingOverlap,
    resumeRestatementOverlap,
    naturalnessPenalty,
  };
}

function makeLetter(paragraphs: string[]): LetterContent {
  return {
    kind: "cover_letter",
    header: { name: "Sam Rivera", headline: "", email: "sam@example.test", phone: "555-0100", location: "Calgary, AB", links: [] },
    date: "December 15, 2026",
    recipient: { company: "Acme Payments", lines: [] },
    greeting: "Dear Hiring Team,",
    paragraphs: paragraphs.map((text, i) => ({ id: `p${i + 1}`, text, sourceIds: [], origin: "ai" as const })),
    closing: "Sincerely,",
    signature: "Sam Rivera",
    tone: "formal",
    length: "standard",
  };
}

describe("Offline Cover Letter Authenticity Benchmark (CL-B blind spot vs v2.0 signals)", () => {
  const voiceTraits = [
    "Finds satisfaction in persisting through unsuccessful attempts until discovering a working technical breakthrough.",
    "Enjoys getting into the technical weeds of difficult engineering problems and understanding root causes.",
  ];
  const resumeBullets = [
    "Built an on-premises Go, Python, and Svelte simulation pipeline for propulsion and simulation teams to replay historical flight data and run validation tests",
  ];

  it("demonstrates the CL-B blind spot: stiff report-like letter passes existing letterStyleChecks with 0 findings, while new authenticity signals flag all 4 defects", () => {
    const stiffParagraphs = [
      "On my capstone team, I implemented incident processing with SQLite transactions and an offline SMS provider. Those distinctions are relevant to Acme Payments's backend work because they give engineers a precise account of system state.",
      "I also built an on-premises simulation pipeline in Go, Python, and Svelte for propulsion and simulation teams to replay historical flight data and run validation tests.",
      "I find satisfaction in persisting through unsuccessful attempts until discovering a working technical breakthrough. I want to bring that approach to Acme Payments's Backend role, where the work includes reliability.",
    ];
    const stiff = makeLetter(stiffParagraphs);

    // Existing deterministic style check sees 0 issues (blind spot).
    expect(letterStyleChecks(stiff, { title: "Software Engineer I, Backend", company: "Acme Payments" })).toEqual([]);

    // Proposed offline authenticity benchmark catches all 4 issues.
    const signals = evaluateAuthenticitySignals(stiffParagraphs.join(" "), voiceTraits, resumeBullets);
    expect(signals.forcedIntrospection.length).toBeGreaterThanOrEqual(1);
    expect(signals.manufacturedBridges.length).toBeGreaterThanOrEqual(2);
    expect(signals.voiceParrotingOverlap).toBeGreaterThanOrEqual(0.5);
    expect(signals.resumeRestatementOverlap).toBeGreaterThanOrEqual(0.6);
    expect(signals.naturalnessPenalty).toBeGreaterThanOrEqual(65);
  });

  it("scores a natural, engineer-to-engineer letter with 0 authenticity penalties", () => {
    const naturalParagraphs = [
      "When someone cancels an emergency alert mid-flight, the hardest bug isn't stopping the queue — it's handling the message that already left the server. On my capstone backend, I split provider acceptance from final delivery and wrote follow-up cancellation notices in the same SQLite transaction so the UI never lied about what went out.",
      "During my internship, our main automation job took two minutes per run and was painful to debug because everything lived in one giant flow. Breaking it into small single-purpose child flows dropped runtime to 15 seconds and cut my own debugging time from hours to a few minutes.",
      "I'm applying for Acme Payments's Backend Engineer role because payment systems run into the same edge cases around partial failures and retries, and I'd like to keep working on that class of problems.",
    ];

    const signals = evaluateAuthenticitySignals(naturalParagraphs.join(" "), voiceTraits, resumeBullets);
    expect(signals.forcedIntrospection).toEqual([]);
    expect(signals.manufacturedBridges).toEqual([]);
    expect(signals.voiceParrotingOverlap).toBeLessThan(0.1);
    expect(signals.resumeRestatementOverlap).toBeLessThan(0.1);
    expect(signals.naturalnessPenalty).toBe(0);
  });

  it("evaluates controlled offline authenticity across all 3 role families (Backend/Full-Stack, ML/Data, Embedded)", () => {
    const roleFixtures = [
      {
        family: "backend_fullstack",
        natural:
          "During my internship, a single monolithic workflow took two minutes per run and was painful to debug. Splitting it into small single-purpose child flows cut runtime to 15 seconds and dropped my bug-fix time from hours to minutes. That kind of reliability work is why I'm applying for your backend internship.",
        stiff:
          "I find satisfaction in persisting through unsuccessful attempts until discovering a working technical breakthrough. Those distinctions are relevant to Acme's backend work because they ensure maintainability. I want to bring that approach to Acme's Full Stack role.",
      },
      {
        family: "ml_data",
        natural:
          "For our flight-test visualization tool, plotting roughly one million sensor points froze the browser. Averaging overview frames while keeping full-resolution chunks loaded on demand kept the UI responsive without losing raw data for post-flight checks.",
        stiff:
          "I enjoy tracing failures across components. This is directly relevant to DataCorp's analytics work because reliable pipelines matter. I would bring that same discipline to DataCorp's ML team.",
      },
      {
        family: "embedded",
        natural:
          "When an emergency alert is cancelled mid-flight, stopping the local queue isn't enough if a packet already left the device. Recording alert state and follow-up notices in one SQLite transaction kept the device log accurate during offline tests.",
        stiff:
          "I find satisfaction in narrowing a problem through unsuccessful attempts. Those distinctions are relevant to EmbeddedCorp's firmware team because deterministic state matters.",
      },
    ];

    for (const fx of roleFixtures) {
      const nat = evaluateAuthenticitySignals(fx.natural, voiceTraits, resumeBullets);
      const stf = evaluateAuthenticitySignals(fx.stiff, voiceTraits, resumeBullets);
      expect(nat.naturalnessPenalty, fx.family).toBe(0);
      expect(stf.naturalnessPenalty, fx.family).toBeGreaterThanOrEqual(30);
    }
  });

  it("verifies Voice Profile v2.0 injects approved owner samples, separates style from motivations, and preserves v1 backward compatibility", () => {
    const v1Legacy = readVoiceProfile({
      voiceProfile: {
        version: 1,
        items: [{ id: "m1", kind: "motivation", text: "Enjoys root-cause debugging", status: "owner_confirmed", scope: "reusable", scopeKey: null, evidenceIds: [], source: "owner", updatedAt: "2026-12-12T00:00:00Z" }],
        style: { formality: "balanced", technicalDetail: "deep", directness: "direct", sentenceStyle: null, vocabulary: null, openingStyle: null, closingStyle: null, dislikedPhrases: [], aiMention: "natural" },
        samples: [],
      },
    });
    expect(v1Legacy.version).toBe(1);
    expect(v1Legacy.style.technicalDepthCap).toBeNull();

    const v2 = emptyVoiceProfile();
    v2.style.naturalRegister = "Plain engineer-to-engineer note";
    v2.style.dislikedPatterns = ["Forced personal introspection", "Manufactured employer bridges"];
    v2.styleExemplars = [
      {
        id: "ex-1",
        label: "Real project update",
        text: "Breaking the job into smaller child flows cut runtime from two minutes to 15 seconds.",
        verdict: "approved",
        reason: "Direct and plain",
        origin: "owner_written",
        status: "owner_confirmed",
      },
      {
        id: "ex-2",
        label: "Rejected stiff paragraph",
        text: "I find satisfaction in persisting through unsuccessful attempts.",
        verdict: "rejected",
        reason: "Forced introspection",
        origin: "ai_rejected",
        status: "owner_confirmed",
      },
    ];

    const block = voiceBlock(v2, { applicationId: "app-1", company: "Affirm" });
    expect(block).toContain("Owner-written style samples");
    expect(block).toContain("Breaking the job into smaller child flows");
    expect(block).toContain("Rejected examples");
    expect(block).toContain("Forced introspection");
    expect(block).toContain("Writing patterns to avoid: Forced personal introspection; Manufactured employer bridges.");

    // Verify v2 precedence: legacy v1 technicalDetail="deep" & reflective sentenceStyle/vocabulary NEVER override v2 settings.
    const upgraded = readVoiceProfile({
      voiceProfile: {
        version: 2,
        items: [],
        style: {
          formality: "balanced",
          technicalDetail: "deep",
          technicalDepthCap: "moderate",
          naturalRegister: "Plain, direct engineer-to-engineer note",
          directness: "direct",
          sentenceStyle: "Reflective, technically curious, cause-and-effect-oriented.",
          vocabulary: "Precise engineering mechanisms and concrete outcomes.",
          openingStyle: null,
          closingStyle: null,
          dislikedPhrases: [],
          dislikedPatterns: [],
          aiMention: "natural",
        },
        samples: [],
        styleExemplars: [
          { id: "ok1", label: "Real note", text: "Kept it direct.", verdict: "approved", reason: "Natural", origin: "owner_written", status: "owner_confirmed" },
          { id: "bad1", label: "AI slop", text: "I find satisfaction in tracing failures.", verdict: "rejected", reason: "Stiff", origin: "ai_rejected", status: "owner_confirmed" },
          // Even if verdict=approved, an ai_rejected origin is NEVER injected as an approved owner sample:
          { id: "bad2", label: "Mislabelled AI", text: "Should never appear as owner sample.", verdict: "approved", reason: "", origin: "ai_rejected", status: "owner_confirmed" },
        ],
      },
    });
    const upBlock = voiceBlock(upgraded, { applicationId: "app-1", company: "Affirm" });
    expect(upBlock).toContain("technical depth cap: moderate");
    expect(upBlock).not.toContain("technical depth cap: deep");
    expect(upBlock).toContain("register: Plain, direct engineer-to-engineer note");
    expect(upBlock).not.toContain("Reflective, technically curious");
    expect(upBlock).not.toContain("Precise engineering mechanisms");
    expect(upBlock).toContain("Kept it direct.");
    expect(upBlock).not.toContain("Should never appear as owner sample.");
    expect(upBlock.indexOf("Owner-written style samples")).toBeLessThan(upBlock.indexOf("Rejected examples"));
  });

  it("keeps Writer v3.1 and Critique v3.1 isolated behind explicit opt-in flags while v2 remains production default", () => {
    expect(LETTER_VERSIONS.v3).toEqual({
      writer: "letter-generate-v3.1",
      skill: "cover-letter-writer-v3",
      review: "letter-review-v3.1",
    });
    expect(letterWriterFromEnv({ PROREZ_LETTER_WRITER: "v2" })).toBe("v2");
    expect(letterReviewFromEnv({ PROREZ_LETTER_REVIEW: "v2" })).toBe("v2");
    expect(letterWriterFromEnv({ PROREZ_LETTER_WRITER: "v3" })).toBe("v3");
    expect(letterReviewFromEnv({ PROREZ_LETTER_REVIEW: "v3" })).toBe("v3");

    expect(LETTER_GENERATE_SYSTEM_V3).toContain("personal professional introduction");
    expect(LETTER_GENERATE_SYSTEM_V3).toContain("NEVER invent specific technical interests");
    expect(LETTER_REVIEW_SYSTEM_V3).toContain("NEVER reward technically relevant but unsupported company-specific motivations");
    expect(LETTER_REVIEW_SYSTEM_V3).toContain("technical case-study drift");
    expect(LETTER_RUBRIC_V3.id).toBe("letter-review-v3.1");
    expect(LETTER_RUBRIC_V3.weights).toEqual({
      authenticity: 25,
      alignment: 25,
      evidence: 20,
      writing_quality: 15,
      complements_resume: 10,
      structure: 5,
      persuasiveness: 0,
    });
    expect(Object.values(LETTER_RUBRIC_V3.weights).reduce((a, b) => a + b, 0)).toBe(100);
    // Verify letterScore uses v3 weights (25% authenticity + 25% alignment) vs v1/v2 weights.
    const sampleCats = {
      authenticity: { level: 5 },
      alignment: { level: 5 },
      evidence: { level: 3 },
      writing_quality: { level: 3 },
      complements_resume: { level: 3 },
      structure: { level: 3 },
      persuasiveness: { level: 1 },
    };
    expect(letterScore(sampleCats, "v3")).toBe(80);
    expect(letterScore(sampleCats, "v2")).toBe(66);

    // Cache key isolation: v1, v2, and v3.1 produce distinct keys.
    const baseKey = {
      userId: "u1",
      kind: "letter-review" as const,
      documentHash: "dh",
      jobHash: "jh",
      evidenceHash: "eh",
      template: "jakes",
      pageTarget: 1,
      model: { provider: "codex" as const, model: "gpt-6.3-astra", effort: "medium" as const },
      profileHash: "ph",
    };
    const k1 = cacheKey({ ...baseKey, letterReview: "v1" });
    const k2 = cacheKey({ ...baseKey, letterReview: "v2" });
    const k3 = cacheKey({ ...baseKey, letterReview: "v3" });
    expect(new Set([k1, k2, k3]).size).toBe(3);

    const promptNoSamples = letterReviewPromptV3({
      letterText: "[P1] [P1.S1] Test.",
      resumeText: null,
      job: { id: "j1", title: "SWE", company: "Affirm", description: "Backend", responsibilities: [], qualifications: [], postingUrl: null, hash: "h", locations: "" },
      voice: "",
      hasOwnerSamples: false,
      evidenceText: "",
      checks: [],
      reviewItems: [],
      words: 1,
      target: [200, 300],
    });
    expect(promptNoSamples).toContain("No authentic owner-written writing samples are present");
  });

  it("Stage 1 Affirm A/B regression fixtures: flags technical case-study drift and invented employer technical motivations", () => {
    const INVENTED_TECH_MOTIVATION_RE =
      /\b(one question i['’]d be keen to work through with the team is|learn how the team decides when it['’]s safe to retry|investigate (?:your|the team['’]s) (?:payment|retry))\b/i;

    // Anonymized structural fixture of Stage 1 Letter A (v2): 2/4 paragraphs on one alert architecture + invented retry question.
    const stage1LetterAParagraphs = [
      "At ExampleCo, fixing a bug in my workflows took at least 3 hours of trial and error until I split them into child flows and got fixes down to 4–5 minutes.",
      "On CapstoneAlert, I worked through a different backend problem. What should happen if someone cancels an emergency alert while the provider is still processing it? I recorded provider acceptance and delivery separately.",
      "I also had to account for duplicate incident updates using a SQLite transaction and integrated an offline SMS provider for predictable responses.",
      "At PayCo, I'd like to work on backend payment decisions. One question I'd be keen to work through with the team is how to tell when a delayed response makes a retry safe.",
    ];

    // Anonymized structural fixture of Stage 1 Letter B (v3): 3/5 paragraphs on one alert architecture + invented retry motivation.
    const stage1LetterBParagraphs = [
      "Cancelling an SOS alert gets complicated when the message may already be on its way. On CapstoneAlert, I had to account for contacts who had received an alert while others waited in the queue.",
      "I kept track of each contact's alert separately, including whether the SMS provider had accepted the message and whether delivery was confirmed.",
      "There was a limit to what I could guarantee through the database. Retrying an uncertain send could send someone the same text twice. I used an offline SMS provider for integration tests.",
      "At ExampleCo, splitting workflows into smaller child flows cut my bug-fix turnaround from at least 3 hours to about 4–5 minutes.",
      "At PayCo, I'd like to work on the backend systems that process payments and learn how the team decides when it's safe to retry an operation whose outcome is still uncertain.",
    ];

    const singleProjectParagraphShare = (paras: string[], keyword: RegExp) =>
      paras.filter((p) => keyword.test(p)).length / paras.length;

    // Both Stage 1 letters exhibited invented employer technical motivation and >=50% single-project architectural dominance:
    expect(INVENTED_TECH_MOTIVATION_RE.test(stage1LetterAParagraphs.join(" "))).toBe(true);
    expect(INVENTED_TECH_MOTIVATION_RE.test(stage1LetterBParagraphs.join(" "))).toBe(true);
    expect(singleProjectParagraphShare(stage1LetterAParagraphs, /alert|sms|sqlite/i)).toBeGreaterThanOrEqual(0.5);
    expect(singleProjectParagraphShare(stage1LetterBParagraphs, /alert|sms|database|send/i)).toBeGreaterThanOrEqual(0.6);

    // Target v3.1 shape: personal narrative first, <=1 concise paragraph per project, honest role-level closing:
    const targetV31Paragraphs = [
      "What draws me to software engineering is digging into messy bugs, sticking with them through dead ends, and finally getting the system to behave cleanly. I'm applying for PayCo's Backend Engineer role because I want to keep growing on a team where reliability and careful engineering matter.",
      "At ExampleCo, our automation flows were brittle enough that even small fixes took me at least 3 hours of trial and error. Redesigning them into single-purpose child flows cut my own debugging turnaround to about 4–5 minutes and made the system far easier to maintain.",
      "On my university capstone, handling emergency-alert cancellations taught me to be explicit about uncertain delivery states rather than assuming every message succeeded — the same kind of backend reliability work I want to build on in a full-time engineering role.",
      "I'm eager to learn what it takes to become a stronger, more adaptable backend engineer and contribute directly to your team.",
    ];
    expect(INVENTED_TECH_MOTIVATION_RE.test(targetV31Paragraphs.join(" "))).toBe(false);
    expect(singleProjectParagraphShare(targetV31Paragraphs, /alert|capstone|delivery/i)).toBeLessThanOrEqual(0.25);
  });

  it("rejects technical-documentation / abstract-observation openings (Affirm v2 & Stage 1 v3 negative fixtures) and checks employer-swap specificity", () => {
    const TECH_DOC_OPENING_RE =
      /^(?:a cancellation in an alerting system|cancelling an? \w+ alert|when (?:an? )?(?:service|system|database|message|request|packet|job) |in distributed systems|handling \w+ failures)/i;
    const RHETORICAL_TECH_Q_RE = /\?\s*$/;

    const checkOpeningQuality = (firstParagraph: string, employer: string) => {
      const firstSentence = firstParagraph.split(/(?<=[.!?])\s+/)[0] ?? firstParagraph;
      const issues: string[] = [];
      if (TECH_DOC_OPENING_RE.test(firstSentence.trim())) issues.push("technical_doc_or_abstract_opening");
      if (RHETORICAL_TECH_Q_RE.test(firstSentence.trim())) issues.push("technical_rhetorical_question_opening");
      if (!/\b(i|my|i['’]m)\b/i.test(firstSentence)) issues.push("missing_applicant_introduction");
      if (!new RegExp(`\\b(role|position|applying|${employer})\\b`, "i").test(firstParagraph)) {
        issues.push("missing_role_or_company_context");
      }
      return issues;
    };

    // Exact Affirm v2 negative regression fixture:
    const affirmV2Opening =
      "A cancellation in an alerting system has to account for messages that may already be on their way. On my ParaGuardian capstone team, I implemented incident processing that ignores equal or older revisions.";
    const affirmV2Issues = checkOpeningQuality(affirmV2Opening, "Affirm");
    expect(affirmV2Issues).toContain("technical_doc_or_abstract_opening");
    expect(affirmV2Issues).toContain("missing_applicant_introduction");
    expect(affirmV2Issues).toContain("missing_role_or_company_context");

    // Stage 1 v3 negative regression fixture:
    const stage1V3Opening =
      "Cancelling an SOS alert gets complicated when the message may already be on its way. On ParaGuardian, a paragliding safety device my capstone team is developing, I had to account for emergency contacts.";
    const stage1V3Issues = checkOpeningQuality(stage1V3Opening, "Affirm");
    expect(stage1V3Issues).toContain("technical_doc_or_abstract_opening");
    expect(stage1V3Issues).toContain("missing_applicant_introduction");

    // Good adaptive personal opening with company-specific context:
    const strongOpening =
      "I'm a software engineering student applying for Affirm's Software Engineer I, Backend role because I enjoy digging into tough reliability problems and seeing Affirm's recent Stripe checkout expansion lines up directly with payment integration work I've built.";
    expect(checkOpeningQuality(strongOpening, "Affirm")).toEqual([]);

    // Employer-swap specificity check: generic letter stays essentially unchanged if employer name is swapped.
    const genericLetter =
      "I am applying for Acme's Backend Engineer role because I enjoy solving hard bugs and want to grow as a software engineer. At my internship I sped up workflows from 2 minutes to 15 seconds.";
    const swappedGeneric = genericLetter.replace(/\bAcme\b/g, "OtherCorp");
    expect(swappedGeneric.replace(/\bOtherCorp\b/g, "EMPLOYER")).toBe(genericLetter.replace(/\bAcme\b/g, "EMPLOYER"));
    // Employer-specific letter anchored in verified Employer Intelligence (e.g. Stripe UK checkout partnership) carries company-specific substance beyond the name:
    const specificLetter =
      "I'm applying for Affirm's Backend Engineer role after seeing Affirm's June 2026 Stripe partnership for flexible UK checkout, which connects directly to the Stripe PaymentIntents checkout I built in Java and React.";
    expect(specificLetter).toMatch(/Stripe partnership|flexible UK checkout/i);
  });

  it("covers v3.1 refinement fixtures: contribution/curiosity balance, transferable principles, natural reflection, domain equivalence guard, and non-hardcoded adaptive instructions", async () => {
    const { readFile } = await import("node:fs/promises");
    const path = await import("node:path");
    const skillText = await readFile(
      path.join(process.cwd(), "lib", "studio", "skills", "cover-letter-writer-v3", "SKILL.md"),
      "utf8",
    );

    // General writer instructions must NOT hardcode specific projects or employers and must NOT impose a rigid template.
    for (const forbidden of ["ParaGuardian", "ATCO", "Stripe", "Affirm"]) {
      expect(skillText).not.toContain(forbidden);
      expect(LETTER_GENERATE_SYSTEM_V3).not.toContain(forbidden);
    }
    expect(skillText).toContain("Balance contribution and curiosity");
    expect(skillText).toContain("Transferable engineering principles");
    expect(skillText).toContain("Strictly distinguish transferable understanding from direct industry experience");
    expect(skillText).toContain("NOT a rigid paragraph template");
    expect(LETTER_REVIEW_SYSTEM_V3).toContain("excessive learner-focused framing");
    expect(LETTER_REVIEW_SYSTEM_V3).toContain("unsupported equivalence");

    const EXCESSIVE_LEARNER_RE = /\b(learn from experienced engineers|grow into an engineer|want to learn how|develop the judgment|eager to learn from your team)\b/gi;
    const CONTRIBUTION_RE = /\b(bring|built|redesigned|cut|reduced|isolated|prevented|coordinated|can contribute)\b/gi;
    const SUPERFICIAL_TECH_MATCH_RE = /\b(you use \w+ and i (?:also )?know \w+|since both (?:of us|your stack and my project) use)\b/i;
    const UNSUPPORTED_EQUIVALENCE_RE = /\b(just like operating production financial infrastructure|equivalent to running production (?:payments|financial) systems|same as production banking)\b/i;
    const AWKWARD_QUALIFIER_RE = /\bat least about\b/i;

    // 1. Excessively learner-focused fixture vs 2. Confident, evidence-grounded contribution fixture:
    const learnerHeavy =
      "I want to grow into an engineer who can learn from experienced engineers. I want to learn how your team works and develop the judgment to handle complex systems.";
    expect((learnerHeavy.match(EXCESSIVE_LEARNER_RE) ?? []).length).toBeGreaterThanOrEqual(3);
    expect((learnerHeavy.match(CONTRIBUTION_RE) ?? []).length).toBe(0);

    const balancedContribution =
      "I redesigned our internal workflows around isolated child flows, cutting my bug-fix turnaround from 3 hours to 4–5 minutes. I bring that same focus on maintainability and root-cause isolation to your backend team while continuing to deepen my production systems judgment.";
    expect((balancedContribution.match(CONTRIBUTION_RE) ?? []).length).toBeGreaterThanOrEqual(2);
    expect((balancedContribution.match(EXCESSIVE_LEARNER_RE) ?? []).length).toBe(0);

    // 3. Transferable engineering principles across industries (valid, grounded, no domain equivalence):
    const transferable =
      "Working on an emergency alerting capstone forced me to reason carefully about uncertain delivery outcomes, duplicate prevention, and state consistency — principles that transfer directly to reliable backend transaction workflows, even at a much smaller scale than production payments.";
    expect(transferable).toMatch(/uncertain delivery|duplicate prevention|state consistency/i);
    expect(UNSUPPORTED_EQUIVALENCE_RE.test(transferable)).toBe(false);

    // 4. Superficial technology matching fixture:
    const superficialTech =
      "You use Java and I also know Java, and since both your stack and my project use REST APIs, I am a strong fit.";
    expect(SUPERFICIAL_TECH_MATCH_RE.test(superficialTech)).toBe(true);

    // 5. Unsupported equivalence between different engineering domains fixture:
    const unsupportedEquiv =
      "Building my course capstone alerting queue is equivalent to running production financial systems at scale.";
    expect(UNSUPPORTED_EQUIVALENCE_RE.test(unsupportedEquiv)).toBe(true);

    // 6. Natural personal reflection fixture (preserved, passes style checks with 0 issues):
    const naturalReflection =
      "After spending hours working through those flows, it felt good to have a design that made the next problem easier to isolate.";
    const reflectionSignals = evaluateAuthenticitySignals(
      naturalReflection,
      ["enjoy debugging", "root cause"],
      ["Redesigned Power Automate flows into child flows, reducing runtime from 2 minutes to 15 seconds."],
    );
    expect(reflectionSignals.forcedIntrospection).toEqual([]);
    expect(reflectionSignals.manufacturedBridges).toEqual([]);
    expect(reflectionSignals.naturalnessPenalty).toBe(0);

    // 7. Awkward stacked qualifier fixture ("at least about") vs clean phrasing:
    expect(AWKWARD_QUALIFIER_RE.test("Fixing a bug took at least about 3 hours.")).toBe(true);
    expect(AWKWARD_QUALIFIER_RE.test("Fixing a bug took roughly 3 hours.")).toBe(false);

    // 8. Technical case-study prose vs personal narrative check:
    const caseStudyOnly = [
      "The queue tracks provider acceptance separately from delivery confirmation in SQLite.",
      "Retry workers poll pending rows and compare monotonic revision counters.",
      "Offline mock adapters simulate delayed provider webhooks during integration runs.",
    ];
    expect(caseStudyOnly.every((p) => !/\b(i|my|i['’]m)\b/i.test(p))).toBe(true);
  });
});
