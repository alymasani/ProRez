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
});
