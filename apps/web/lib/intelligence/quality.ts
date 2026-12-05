/**
 * Reference standards framework (M13F). Deterministic writing-quality PROXIES and a
 * loader for curated or owner-approved reference material.
 *
 * The proxies are cheap text signals for the ten criteria (specificity,
 * accomplishments, ownership, judgement, outcomes, depth, density, natural style,
 * prioritization, readability). They are not a quality score: a better proxy
 * profile, a fuller page or a higher internal score never shows that the writing
 * is better. That needs blind human (or, deferred, model) judging.
 *
 * References: no reference résumés ship with ProRez and none are generated. A
 * reference set must declare its source ("curated" with a provenance note, or
 * "owner_approved" with the approval date); anything else is rejected. References
 * describe qualities to aim for; their text is never copied into a résumé (see
 * referenceGuidance, which passes criteria and short notes, not the text).
 */
import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { ResumeContent } from "../studio/content";

export const QUALITY_CRITERIA = ["specificity", "accomplishments", "ownership", "judgement", "outcomes", "depth", "density", "natural_style", "prioritization", "readability"] as const;
export type QualityCriterion = typeof QUALITY_CRITERIA[number];

const ACTION = /^(architected|automated|built|created|cut|debugged|delivered|deployed|designed|developed|drove|engineered|implemented|improved|integrated|launched|led|migrated|optimized|owned|profiled|rebuilt|reduced|refactored|replaced|rewrote|scaled|shipped|streamlined|tested|wrote|added|analyzed|benchmarked|containerized|instrumented|modeled|prototyped|validated)\b/i;
const WEAK = /\b(helped|assisted|participated|was responsible for|responsible for|worked on|involved in|exposure to|familiar with)\b/i;
const JUDGEMENT = /\b(instead of|rather than|trade-?off|to avoid|so that|without|constraint|while keeping|chose|evaluated|compared|after profiling|root cause)\b/i;
const OUTCOME = /\b\d[\d,.]*\s*(%|x|×|ms|s|seconds|minutes|hours|days|k|m|users|teams|tests|requests)?\b|\b(from .+ to .+|reducing|cutting|enabling|eliminating|increasing|saving)\b/i;
const BUZZ = /\b(leveraged|synergy|spearheaded|passionate|results-driven|dynamic|go-getter|rockstar|ninja|cutting-edge|best-in-class|world-class|seamlessly|robust solutions?)\b/i;
const TECH = /\b([A-Z][a-zA-Z0-9+#.]{1,}|[a-z]+\.(js|py)|C\+\+|C#|SQL|API|REST|gRPC|CI\/CD)\b/g;

export interface QualityProfile {
  basis: "deterministic_proxy";
  bullets: number;
  /** 0–100 per criterion; null when it cannot be measured from the text. */
  criteria: Record<QualityCriterion, number | null>;
  notes: string[];
}

const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : null);

export function qualityProfile(c: ResumeContent): QualityProfile {
  const bullets = c.entries.flatMap((e) => e.bullets.map((b) => b.text.trim())).filter(Boolean);
  const n = bullets.length;
  const techCount = (t: string) => (t.match(TECH) ?? []).length;
  const openers = bullets.map((b) => b.split(/\s+/)[0]?.toLowerCase() ?? "");
  const repeatedOpeners = openers.length - new Set(openers).size;
  const words = bullets.map((b) => b.split(/\s+/).length);
  const firstEntry = c.entries.find((e) => e.section === "experience" || e.section === "projects");
  const lastEntry = [...c.entries].reverse().find((e) => e.section === "experience" || e.section === "projects");
  const outcomeShare = (bs: { text: string }[]) => (bs.length ? bs.filter((b) => OUTCOME.test(b.text)).length / bs.length : 0);
  const criteria: Record<QualityCriterion, number | null> = {
    specificity: pct(bullets.filter((b) => techCount(b) >= 1 || /\d/.test(b)).length, n),
    accomplishments: pct(bullets.filter((b) => ACTION.test(b) && OUTCOME.test(b)).length, n),
    ownership: n ? Math.max(0, pct(bullets.filter((b) => ACTION.test(b)).length, n)! - pct(bullets.filter((b) => WEAK.test(b)).length, n)!) : null,
    judgement: pct(bullets.filter((b) => JUDGEMENT.test(b)).length, n),
    outcomes: pct(bullets.filter((b) => OUTCOME.test(b)).length, n),
    depth: n ? Math.min(100, Math.round((bullets.reduce((s, b) => s + techCount(b), 0) / n) * 33)) : null,
    density: pct(bullets.filter((b) => b.length >= 90 && b.length <= 230).length, n),
    natural_style: n ? Math.max(0, 100 - pct(bullets.filter((b) => BUZZ.test(b)).length, n)! - Math.round((repeatedOpeners / n) * 50)) : null,
    prioritization: firstEntry && lastEntry && firstEntry !== lastEntry ? (outcomeShare(firstEntry.bullets) >= outcomeShare(lastEntry.bullets) ? 100 : 50) : null,
    readability: pct(words.filter((w) => w <= 38).length, n),
  };
  const notes: string[] = [];
  if (bullets.some((b) => WEAK.test(b))) notes.push("Some bullets use weak ownership phrasing (helped, worked on).");
  if (repeatedOpeners > n / 3) notes.push("Many bullets start with the same verb.");
  if (bullets.some((b) => BUZZ.test(b))) notes.push("Buzzwords present.");
  return { basis: "deterministic_proxy", bullets: n, criteria, notes };
}

// ---------------------------------------------------------------------------
// Reference sets (curated or owner-approved only)
// ---------------------------------------------------------------------------

export const referenceSetSchema = z.object({
  id: z.string().min(1).max(80),
  source: z.enum(["curated", "owner_approved"]),
  /** curated: where the material comes from and its licence; owner_approved: the approval date. */
  provenance: z.string().min(8).max(400),
  approvedAt: z.string().max(40).nullable().default(null),
  items: z.array(z.object({
    id: z.string().min(1).max(80),
    roleFamily: z.string().max(80).default(""),
    text: z.string().min(20).max(2000),
    criteria: z.array(z.enum(QUALITY_CRITERIA)).min(1).max(10),
    note: z.string().max(400).default(""),
  })).max(200),
}).refine((s) => s.source !== "owner_approved" || !!s.approvedAt, { message: "owner_approved references need approvedAt" });
export type ReferenceSet = z.infer<typeof referenceSetSchema>;

/** Loads PROREZ_INTEL_REFERENCES (a JSON file) when set; otherwise there are no references (none ship). */
export async function loadReferenceSet(path: string | undefined = process.env.PROREZ_INTEL_REFERENCES): Promise<{ set: ReferenceSet | null; error: string | null }> {
  if (!path) return { set: null, error: null };
  try {
    const parsed = referenceSetSchema.safeParse(JSON.parse(await readFile(path, "utf8")));
    return parsed.success ? { set: parsed.data, error: null } : { set: null, error: `Reference set rejected: ${parsed.error.issues[0]?.message ?? "invalid"}` };
  } catch (e) {
    return { set: null, error: `Reference set unreadable: ${(e as Error).message.slice(0, 120)}` };
  }
}

/**
 * What a writer prompt may receive from references: the criteria they illustrate and
 * the curator's notes, never the reference text itself (no copying).
 */
export function referenceGuidance(set: ReferenceSet | null, roleFamily: string): string[] {
  if (!set) return [];
  const items = set.items.filter((i) => !i.roleFamily || i.roleFamily === roleFamily).slice(0, 6);
  return items.map((i) => `Quality to aim for (${i.criteria.join(", ")}): ${i.note || "see criteria"}`);
}
