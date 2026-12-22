/**
 * CL2 Personal Voice Profile: the owner's motivations, interests, professional narratives and writing preferences.
 *
 * Stored in master_resumes.letter_preferences.voiceProfile (JSON, no schema change). Facts about work stay in the master
 * evidence; the profile holds what only the owner can say (why, what they enjoy, how they write). Every item records
 * whether the owner confirmed it and where it applies, so a company-specific answer is never reused for another employer.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { sentences } from "./letter-claims";

export { VOICE_CERTAINTY, VOICE_KINDS, WRITER_CERTAINTY, type VoiceCertainty } from "./voice-kinds";
import { VOICE_CERTAINTY, VOICE_KINDS, WRITER_CERTAINTY } from "./voice-kinds";
export const VOICE_SCOPES = ["reusable", "company", "role", "application"] as const;
export type VoiceScope = (typeof VOICE_SCOPES)[number];

export const voiceItemSchema = z.strictObject({
  id: z.string().min(1).max(80),
  kind: z.enum(VOICE_KINDS),
  text: z.string().min(1).max(1500),
  status: z.enum(["owner_confirmed", "unconfirmed"]),
  scope: z.enum(VOICE_SCOPES),
  /** For company scope: the canonical company name; for application scope: the application id; role scope: a role family label. */
  scopeKey: z.string().max(200).nullable().default(null),
  /** Master-evidence ids a story or motivation refers to (context only; facts still come from the evidence). */
  evidenceIds: z.array(z.string().max(80)).max(12).default([]),
  source: z.string().max(200).default("owner"),
  updatedAt: z.string().max(40),
  /** CL-V2: the Personal Intelligence Profile identifier (P01–P13 facts, A01–A07 anecdotes, OC-* owner context). */
  ref: z.string().regex(/^(?:P\d{2}|A\d{2}|OC-[A-Z0-9-]{2,40})$/).optional(),
  /** CL-V2: what kind of truth this is (absent on items written before CL-V2: treated as confirmed when owner_confirmed). */
  certainty: z.enum(VOICE_CERTAINTY).optional(),
  /** CL-V2: retrieval tags (industries, technologies, themes), lower-case. */
  tags: z.array(z.string().min(1).max(40)).max(16).optional(),
  /** CL-V2: short title shown in the profile editor. */
  title: z.string().max(120).optional(),
});
export type VoiceItem = z.infer<typeof voiceItemSchema>;

export const voiceStyleSchema = z.strictObject({
  formality: z.enum(["formal", "balanced", "conversational"]).nullable().default(null),
  technicalDetail: z.enum(["light", "moderate", "deep"]).nullable().default(null),
  /** Voice Profile v2.0: caps technical depth in cover letters (recommended "moderate" when configured). */
  technicalDepthCap: z.enum(["light", "moderate", "deep"]).nullable().optional().default(null),
  /** Voice Profile v2.0: natural writing register guidance (separate from personal motivations). */
  naturalRegister: z.string().max(400).nullable().optional().default(null),
  directness: z.enum(["direct", "measured"]).nullable().default(null),
  sentenceStyle: z.string().max(300).nullable().default(null),
  vocabulary: z.string().max(300).nullable().default(null),
  openingStyle: z.string().max(300).nullable().default(null),
  closingStyle: z.string().max(300).nullable().default(null),
  dislikedPhrases: z.array(z.string().max(120)).max(60).default([]),
  /** Voice Profile v2.0: structural anti-patterns to avoid (e.g. forced introspection, manufactured employer bridges). */
  dislikedPatterns: z.array(z.string().max(160)).max(40).optional().default([]),
  /** "natural": AI may be mentioned when it genuinely supports motivation or role relevance; never forced. */
  aiMention: z.enum(["natural", "avoid"]).default("natural"),
});
export const voiceSampleSchema = z.strictObject({ id: z.string().max(80), text: z.string().min(1).max(6000), source: z.string().max(200), status: z.enum(["owner_confirmed", "unconfirmed"]) });

/** Voice Profile v2.0: explicit owner-approved or owner-rejected writing exemplars with reasons. */
export const voiceExemplarSchema = z.strictObject({
  id: z.string().min(1).max(80),
  label: z.string().min(1).max(120),
  text: z.string().min(1).max(1800),
  verdict: z.enum(["approved", "rejected"]),
  reason: z.string().max(300).default(""),
  /** Explicitly records provenance ("owner_written" vs "ai_rejected"); never silently classifies AI text as owner-written. */
  origin: z.enum(["owner_written", "ai_rejected"]).default("owner_written"),
  status: z.enum(["owner_confirmed", "unconfirmed"]).default("owner_confirmed"),
});
export type VoiceExemplar = z.infer<typeof voiceExemplarSchema>;

export const voiceProfileSchema = z.strictObject({
  version: z.union([z.literal(1), z.literal(2)]).default(2),
  items: z.array(voiceItemSchema).max(300).default([]),
  style: voiceStyleSchema.default(() => voiceStyleSchema.parse({})),
  samples: z.array(voiceSampleSchema).max(10).default([]),
  styleExemplars: z.array(voiceExemplarSchema).max(8).optional().default([]),
  /**
   * CL-V2 attribution guardrails the owner confirmed (e.g. "these three metrics are one redesign", "X's work is not
   * mine"). `subjects` decide when a rule is sent: any subject word in the selected evidence or job, or always if empty.
   */
  attribution: z.array(z.strictObject({ id: z.string().min(1).max(80), subjects: z.array(z.string().min(2).max(60)).max(8).default([]), rule: z.string().min(1).max(600) })).max(40).optional(),
});
export type VoiceProfile = z.infer<typeof voiceProfileSchema>;

export const emptyVoiceProfile = (): VoiceProfile => voiceProfileSchema.parse({ version: 2 });
export function readVoiceProfile(prefs: unknown): VoiceProfile {
  const raw = prefs && typeof prefs === "object" ? (prefs as Record<string, unknown>).voiceProfile : undefined;
  const parsed = voiceProfileSchema.safeParse(raw);
  return parsed.success ? parsed.data : emptyVoiceProfile();
}

/** The application this letter is for: what decides which scoped items apply. */
export interface VoiceTarget { applicationId: string | null; company: string; roleFamily?: string | null }

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** Owner-confirmed items that apply to this application. Unconfirmed items never reach the writer or the guard. */
export function applicableItems(p: VoiceProfile, t: VoiceTarget): VoiceItem[] {
  return p.items.filter((i) => i.status === "owner_confirmed" && (!i.certainty || WRITER_CERTAINTY.has(i.certainty)) && (
    i.scope === "reusable"
    || (i.scope === "company" && !!i.scopeKey && norm(i.scopeKey) === norm(t.company))
    || (i.scope === "application" && !!t.applicationId && i.scopeKey === t.applicationId)
    || (i.scope === "role" && !!i.scopeKey && !!t.roleFamily && norm(i.scopeKey) === norm(t.roleFamily))));
}

/** Text the guard accepts as confirmed motivation for this application (plus the application's own notes). */
export function confirmedMotivations(p: VoiceProfile, t: VoiceTarget, applicationNotes = ""): string[] {
  // Personal Intelligence items (P/A refs) belong to the v4 writer's selective retrieval; v1–v3 keep their old inputs.
  const items = applicableItems(p, t).filter((i) => i.kind !== "identity" && !i.ref).map((i) => i.text);
  return applicationNotes.trim() ? [...items, applicationNotes.trim()] : items;
}

/**
 * The prompt block (Voice Profile v2.0). Separates personal motivations/context from writing-style guidance,
 * and injects bounded, owner-confirmed writing samples & style exemplars as cadence/register reference only.
 */
export function voiceBlock(p: VoiceProfile, t: VoiceTarget, applicationNotes = "", opts: { items?: boolean } = {}): string {
  // CL-V2 (v4 writer): items: false returns the writing-style part only; personal items come from selective retrieval.
  // Items with a Personal Intelligence ref (P01…, A01…) are retrieved selectively by v4 only, so importing the
  // profile never changes a v1–v3 prompt.
  const items = opts.items === false ? [] : applicableItems(p, t).filter((i) => !i.ref);
  const by = (k: VoiceItem["kind"]) => items.filter((i) => i.kind === k).map((i) => `- ${i.text}${i.scope !== "reusable" ? ` [${i.scope === "company" ? "for this employer" : i.scope === "application" ? "for this application" : "for this kind of role"}]` : ""}`);
  const s = p.style;
  // Voice Profile v2.0 precedence: explicit v2 fields (`technicalDepthCap`, `naturalRegister`) supersede
  // legacy v1 defaults (`technicalDetail: deep`, reflective `sentenceStyle`/`vocabulary`) so old v1 settings
  // never contradict or override the natural writing register.
  const effectiveDepth = s.technicalDepthCap ?? s.technicalDetail;
  const style = [
    s.formality && `formality: ${s.formality}`,
    effectiveDepth && `technical depth cap: ${effectiveDepth}`,
    s.directness && `directness: ${s.directness}`,
    s.naturalRegister && `register: ${s.naturalRegister}`,
    !s.naturalRegister && s.sentenceStyle && `sentences: ${s.sentenceStyle}`,
    !s.naturalRegister && s.vocabulary && `vocabulary: ${s.vocabulary}`,
    !s.naturalRegister && s.openingStyle && `openings: ${s.openingStyle}`,
    !s.naturalRegister && s.closingStyle && `closings: ${s.closingStyle}`,
  ].filter(Boolean);

  const confirmedSamples = p.samples.filter((x) => x.status === "owner_confirmed").slice(0, 2);
  const approvedExemplars = (p.styleExemplars ?? []).filter((e) => e.status === "owner_confirmed" && e.verdict === "approved" && e.origin === "owner_written").slice(0, 3);
  const rejectedExemplars = (p.styleExemplars ?? []).filter((e) => e.status === "owner_confirmed" && e.verdict === "rejected").slice(0, 2);

  const sampleBlocks: string[] = [];
  for (const ex of approvedExemplars) {
    sampleBlocks.push(`- [Approved owner sample — ${ex.label}${ex.reason ? `; why it works: ${ex.reason}` : ""}]:\n  "${ex.text.trim().slice(0, 900)}"`);
  }
  for (const sm of confirmedSamples) {
    if (sampleBlocks.length >= 3) break;
    sampleBlocks.push(`- [Approved owner sample — ${sm.source}]:\n  "${sm.text.trim().slice(0, 900)}"`);
  }
  const rejectedBlocks = rejectedExemplars.map(
    (ex) => `- [Rejected example — ${ex.label}${ex.reason ? `; avoid because: ${ex.reason}` : ""}]:\n  "${ex.text.trim().slice(0, 500)}"`,
  );

  const parts = [
    // Section A: Personal motivations & engineering philosophy (let them come through naturally with warmth)
    by("identity").length && `Who the candidate is as an engineer:\n${by("identity").join("\n")}`,
    by("interest").length && `Confirmed interests (express naturally where relevant):\n${by("interest").join("\n")}`,
    by("motivation").length && `Confirmed motivations & engineering mindset (let these come through naturally with warmth and authenticity; never copy sentences verbatim):\n${by("motivation").join("\n")}`,
    by("story").length && `Confirmed first-person stories behind their work:\n${by("story").join("\n")}`,
    by("goal").length && `Career goals:\n${by("goal").join("\n")}`,
    applicationNotes.trim() && `The candidate's own notes for this application:\n${applicationNotes.trim().slice(0, 1200)}`,
    // Section B: Writing-style instructions (separate from motivations)
    style.length && `Writing style & register: ${style.join("; ")}.`,
    s.dislikedPhrases.length && `Phrases the candidate dislikes (never use): ${s.dislikedPhrases.map((x) => `"${x}"`).join(", ")}.`,
    (s.dislikedPatterns?.length ?? 0) > 0 && `Writing patterns to avoid: ${s.dislikedPatterns!.join("; ")}.`,
    `AI: ${s.aiMention === "avoid" ? "do not mention AI." : "mention AI only where it genuinely supports the candidate's stated motivation or the role; never add it for its own sake."}`,
    sampleBlocks.length > 0 && `Owner-written style samples (match warmth, directness, and energy in clean professional prose; NEVER copy sentences/facts or imitate casual typos/grammar):\n${sampleBlocks.join("\n")}`,
    rejectedBlocks.length > 0 && `Rejected examples (do not write like this):\n${rejectedBlocks.join("\n")}`,
  ].filter(Boolean);
  return parts.length ? parts.join("\n\n") : "";
}

export function voiceHash(p: VoiceProfile, t: VoiceTarget, applicationNotes = ""): string {
  return createHash("sha256").update(JSON.stringify({ b: voiceBlock(p, t, applicationNotes), m: confirmedMotivations(p, t, applicationNotes) })).digest("hex").slice(0, 16);
}

// ---------------------------------------------------------------------------
// Motivation questions
// ---------------------------------------------------------------------------

export interface MotivationQuestion { text: string; scope: Exclude<VoiceScope, "application">; why: string }

const ROLE_WORDS = /\b(?:role|position|internship|co-?op|this (?:team|work|job)|the posting|part of the role|responsibilit|day-to-day)\b/i;
/** Scope from the question text, never from the generator's say-so. */
export function questionScope(q: string, company: string, names: readonly string[] = []): MotivationQuestion["scope"] {
  const n = [company, ...names].filter((x) => x.trim().length > 2).map(norm);
  if (n.some((x) => norm(q).includes(x))) return "company";
  if (ROLE_WORDS.test(q)) return "role";
  return "reusable";
}

const words = (t: string) => new Set((t.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !/^(?:what|which|would|most|like|draws|your|this|that|about|work|role|part|with|from|deepen|want|kind|does|have|they)$/.test(w)));
/**
 * Keeps only questions the profile does not already answer, and at most `max`. A company question is answered when a
 * confirmed item exists for that company; any question is answered when a confirmed applicable item covers its topic.
 */
export function filterQuestions(qs: readonly string[], p: VoiceProfile, t: VoiceTarget, names: readonly string[] = [], max = 2): MotivationQuestion[] {
  const items = applicableItems(p, t);
  const out: MotivationQuestion[] = [];
  for (const q of qs) {
    const scope = questionScope(q, t.company, names);
    if (scope === "company" && items.some((i) => i.scope === "company" && (i.kind === "motivation" || i.kind === "interest"))) continue;
    const qw = words(q);
    if (items.some((i) => { const iw = words(i.text); let k = 0; for (const x of qw) if (iw.has(x)) k++; return k >= 2; })) continue;
    if (out.some((o) => o.text === q)) continue;
    out.push({ text: q, scope, why: scope === "company" ? "Only you can say what draws you to this employer." : scope === "role" ? "Your interest in this kind of work would make the letter specific." : "A reusable motivation helps every future letter." });
    if (out.length >= max) break;
  }
  return out;
}

/** An answer the owner chose to save. Scope decides reuse: company answers never leave that employer. */
export function addAnswer(p: VoiceProfile, a: { question: string; answer: string; scope: VoiceScope; company: string; applicationId: string | null; now?: Date }): VoiceProfile {
  const text = a.answer.trim();
  if (!text) return p;
  const kind: VoiceItem["kind"] = /\b(?:enjoy|interest|curious|fascinat)/i.test(text) && a.scope === "reusable" ? "interest" : "motivation";
  const scopeKey = a.scope === "company" ? a.company : a.scope === "application" ? a.applicationId : a.scope === "role" ? sentences(a.question)[0]?.slice(0, 200) ?? null : null;
  const item: VoiceItem = voiceItemSchema.parse({
    id: `v-${createHash("sha256").update(`${a.scope}|${scopeKey}|${text}`).digest("hex").slice(0, 12)}`,
    kind, text, status: "owner_confirmed", scope: a.scope, scopeKey, evidenceIds: [], source: `answer: ${a.question.slice(0, 160)}`, updatedAt: (a.now ?? new Date()).toISOString(),
  });
  return { ...p, items: [...p.items.filter((i) => i.id !== item.id), item] };
}
