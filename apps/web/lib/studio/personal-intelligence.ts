/**
 * Cover Letter Studio V2: Personal Intelligence. Extends the CL2 Voice Profile (master_resumes.letter_preferences
 * .voiceProfile, no new table) with traceable identifiers (P01–P13 personal facts, A01–A07 anecdotes, OC-* owner
 * context), a certainty label and retrieval tags, and selects only the few items that matter for one job.
 *
 * Boundaries (D2): technical facts stay in Master Evidence (items only point at evidence ids); this module never
 * invents, upgrades or infers a personal fact. Interpretations and inferences reach no writer until the owner promotes
 * them (voice-profile.ts applicableItems).
 */
import { createHash } from "node:crypto";
import { applicableItems, voiceItemSchema, type VoiceCertainty, type VoiceItem, type VoiceProfile, type VoiceTarget } from "./voice-profile";

/** Caps that keep the v4 prompt small (≈10 letters/day): at most this many items and characters. */
export const PERSONAL_MAX_ITEMS = 6;
export const PERSONAL_MAX_CHARS = 2400;

const STOP = new Set("the and for with that this from your you are our will have has who what when where into about their they them than then also more most such able work team role".split(" "));
const tokens = (s: string) => new Set((s.toLowerCase().match(/[a-z][a-z0-9+#.-]{2,}/g) ?? []).filter((w) => !STOP.has(w)));

export interface PersonalJob { title: string; company: string; description: string; qualifications?: readonly string[]; responsibilities?: readonly string[] }
export interface SelectedItem { item: VoiceItem; score: number; reasons: string[] }

/** Kinds that anchor a letter's opening; one is kept when available even without a keyword match. */
const ANCHOR_KINDS: ReadonlySet<VoiceItem["kind"]> = new Set(["philosophy", "identity", "motivation", "anecdote", "story"]);

/**
 * Relevance-ranked, owner-confirmed items for this job: tag and keyword overlap with the job text, company/role scope
 * first, at most one item per ref, at least one anchor (origin, philosophy or anecdote) when the profile has one.
 */
export function selectPersonalContext(p: VoiceProfile, t: VoiceTarget, job: PersonalJob, max = PERSONAL_MAX_ITEMS): SelectedItem[] {
  const jobWords = tokens([job.title, job.company, job.description, ...(job.qualifications ?? []), ...(job.responsibilities ?? [])].join(" "));
  const scored = applicableItems(p, t).map((item): SelectedItem => {
    const reasons: string[] = [];
    let score = 0;
    if (item.scope !== "reusable") { score += 5; reasons.push(`scoped to this ${item.scope}`); }
    const tagHits = (item.tags ?? []).filter((g) => g.split(/\s+/).every((w) => jobWords.has(w.toLowerCase())));
    if (tagHits.length) { score += 3 * tagHits.length; reasons.push(`tags: ${tagHits.join(", ")}`); }
    const textHits = [...tokens(item.text)].filter((w) => jobWords.has(w));
    if (textHits.length) { score += Math.min(4, textHits.length * 0.5); reasons.push(`shares: ${textHits.slice(0, 5).join(", ")}`); }
    return { item, score, reasons };
  }).sort((a, b) => b.score - a.score || (a.item.ref ?? "~").localeCompare(b.item.ref ?? "~"));

  const out: SelectedItem[] = [];
  const seenRefs = new Set<string>();
  let chars = 0;
  const take = (s: SelectedItem) => {
    if (out.length >= max || out.includes(s) || (s.item.ref && seenRefs.has(s.item.ref)) || chars + s.item.text.length > PERSONAL_MAX_CHARS) return;
    out.push(s); chars += s.item.text.length; if (s.item.ref) seenRefs.add(s.item.ref);
  };
  for (const s of scored) if (s.score > 0) take(s);
  if (!out.some((s) => ANCHOR_KINDS.has(s.item.kind))) {
    const anchor = scored.find((s) => ANCHOR_KINDS.has(s.item.kind));
    if (anchor) { if (out.length >= max) out.pop(); take({ ...anchor, reasons: [...anchor.reasons, "opening anchor"] }); }
  }
  return out;
}

const CERTAINTY_NOTE: Record<VoiceCertainty, string> = {
  confirmed_fact: "confirmed fact",
  confirmed_aspiration: "aspiration: future learning only, never an existing skill",
  documented_evidence: "documented in evidence",
  supported_interpretation: "interpretation",
  unconfirmed_inference: "inference",
};

/** Attribution rules relevant to this letter: subject words present in the job or the selected evidence text. */
export function applicableAttribution(p: VoiceProfile, context: string): string[] {
  const text = context.toLowerCase();
  return (p.attribution ?? []).filter((r) => !r.subjects.length || r.subjects.some((s) => text.includes(s.toLowerCase()))).map((r) => r.rule);
}

/** The v4 prompt block: labelled items (ref, kind, certainty) plus attribution rules. Empty when nothing applies. */
export function personalBlock(selected: readonly SelectedItem[], attribution: readonly string[] = []): string {
  const lines = selected.map(({ item }) => {
    const cert = item.certainty ?? (item.kind === "aspiration" || item.kind === "learning" || item.kind === "goal" ? "confirmed_aspiration" : "confirmed_fact");
    return `- [${item.ref ?? item.id}; ${item.kind}; ${CERTAINTY_NOTE[cert]}${item.evidenceIds.length ? `; evidence ${item.evidenceIds.join(", ")}` : ""}] ${item.text}`;
  });
  const parts = [
    lines.length && `Personal Intelligence (owner-confirmed; use selectively, only where it creates a genuine connection; never add details beyond these words):\n${lines.join("\n")}`,
    attribution.length && `Attribution rules (must hold in every sentence):\n${attribution.map((r) => `- ${r}`).join("\n")}`,
  ].filter(Boolean);
  return parts.join("\n\n");
}

// ---------------------------------------------------------------------------
// Import of ProRez_Personal_Intelligence_Profile.md (and owner seed JSON)
// ---------------------------------------------------------------------------

const KIND_WORDS: [RegExp, VoiceItem["kind"]][] = [
  [/\b(?:aspir\w*|ambitions?|hope to|want to become|future)\b/i, "aspiration"],
  [/\b(?:learn(?:ing)? goal|want to learn|learning aspiration)\b/i, "learning"],
  [/\b(?:philosoph\w*|approach to engineering|i believe)\b/i, "philosophy"],
  [/\b(?:value|principle)s?\b/i, "value"],
  [/\b(?:interests?|hobb(?:y|ies)|enjoy\w*)\b/i, "interest"],
  [/\b(?:motivat\w*|why i)\b/i, "motivation"],
];

export interface ImportedItem { ref: string; title: string; text: string; kind: VoiceItem["kind"]; certainty: VoiceCertainty }

/**
 * Parses P01–P13 / A01–A07 entries from the profile markdown. Accepted entry shapes: a heading ("### P01 — Title"),
 * a list item ("- **P01** Title: text" / "- P01: text") or a table row ("| P01 | Title | text |"). The text runs to the
 * next entry or heading. A01–A07 are anecdotes; P-entries take their kind from their words. Certainty: P → confirmed
 * fact unless the entry says aspiration/interpretation/unconfirmed; A → documented evidence (an anecdote still needs
 * its evidence ids for any technical claim).
 */
export function parsePersonalProfileMarkdown(md: string): ImportedItem[] {
  const entry = /^(?:#{1,6}\s*|[-*]\s*|\|\s*)?\**\s*(P\d{2}|A\d{2})\b\**\s*(?:[|:—–-]\s*)?(.*)$/;
  const out: ImportedItem[] = [];
  let cur: { ref: string; head: string; body: string[] } | null = null;
  const flush = () => {
    if (!cur) return;
    const cells = cur.head.split("|").map((c) => c.trim().replace(/\*\*/g, "")).filter(Boolean);
    const [titleRaw, ...rest] = cells.length > 1 ? cells : cur.head.replace(/\*\*/g, "").split(/:\s+/);
    const title = (titleRaw ?? "").trim().slice(0, 120);
    const text = [rest.join(" "), ...cur.body].join(" ").replace(/\s+/g, " ").trim() || title;
    const all = `${title} ${text}`;
    const anecdote = cur.ref.startsWith("A");
    const kind: VoiceItem["kind"] = anecdote ? "anecdote" : KIND_WORDS.find(([re]) => re.test(all))?.[1] ?? "identity";
    const certainty: VoiceCertainty = /\bunconfirmed|inferred|inference\b/i.test(all) ? "unconfirmed_inference"
      : /\binterpretation\b/i.test(all) ? "supported_interpretation"
        : anecdote ? "documented_evidence" : kind === "aspiration" || kind === "learning" ? "confirmed_aspiration" : "confirmed_fact";
    if (text) out.push({ ref: cur.ref, title, text: text.slice(0, 1500), kind, certainty });
    cur = null;
  };
  for (const raw of md.split(/\r?\n/)) {
    const line = raw.trim();
    const m = line.match(entry);
    if (m && !/^\|\s*-/.test(line)) { flush(); cur = { ref: m[1], head: m[2].replace(/\|\s*$/, ""), body: [] }; continue; }
    if (/^#{1,6}\s/.test(line)) { flush(); continue; }
    if (cur && line && !/^\|?\s*-{3,}/.test(line)) cur.body.push(line.replace(/^[-*]\s+/, ""));
  }
  flush();
  // First occurrence of a ref wins (a later table of contents must not overwrite the entry).
  return out.filter((x, i) => out.findIndex((y) => y.ref === x.ref) === i);
}

/**
 * Merges imported items by ref. Owner edits win: an existing item with the same ref whose source is not the import is
 * kept as is. Imported items enter as `unconfirmed` unless `ownerConfirmed` (the owner states the file is theirs and
 * confirmed); interpretations and inferences are never confirmed by import.
 */
export function mergePersonalItems(p: VoiceProfile, items: readonly ImportedItem[], opts: { source: string; ownerConfirmed: boolean; now?: Date }): { profile: VoiceProfile; added: string[]; updated: string[]; kept: string[] } {
  const now = (opts.now ?? new Date()).toISOString();
  const added: string[] = [], updated: string[] = [], kept: string[] = [];
  const next = [...p.items];
  for (const it of items) {
    const idx = next.findIndex((x) => x.ref === it.ref);
    if (idx >= 0 && next[idx].source !== opts.source) { kept.push(it.ref); continue; }
    const confirmable = it.certainty !== "supported_interpretation" && it.certainty !== "unconfirmed_inference";
    const item = voiceItemSchema.parse({
      id: idx >= 0 ? next[idx].id : `pi-${createHash("sha256").update(it.ref).digest("hex").slice(0, 10)}`,
      kind: it.kind, text: it.text, title: it.title || undefined, ref: it.ref, certainty: it.certainty,
      status: opts.ownerConfirmed && confirmable ? "owner_confirmed" : "unconfirmed",
      scope: "reusable", scopeKey: null, evidenceIds: idx >= 0 ? next[idx].evidenceIds : [], tags: idx >= 0 ? next[idx].tags : undefined,
      source: opts.source, updatedAt: now,
    });
    if (idx >= 0) { next[idx] = item; updated.push(it.ref); } else { next.push(item); added.push(it.ref); }
  }
  return { profile: { ...p, items: next }, added, updated, kept };
}

/** Owner review actions on one item. Promotion is the only path from interpretation to fact. */
export type PersonalAction =
  | { op: "promote"; certainty: "confirmed_fact" | "confirmed_aspiration" | "documented_evidence" }
  | { op: "unconfirm" }
  | { op: "edit"; text: string; tags?: string[]; title?: string }
  | { op: "remove" };

export function applyPersonalAction(p: VoiceProfile, id: string, a: PersonalAction, now = new Date()): VoiceProfile | null {
  const idx = p.items.findIndex((i) => i.id === id);
  if (idx < 0) return null;
  if (a.op === "remove") return { ...p, items: p.items.filter((i) => i.id !== id) };
  const cur = p.items[idx];
  const patch: Partial<VoiceItem> = a.op === "promote" ? { status: "owner_confirmed", certainty: a.certainty }
    : a.op === "unconfirm" ? { status: "unconfirmed" }
      // An owner edit is the owner's own words: it stays confirmed if it was, and later imports no longer overwrite it.
      : { text: a.text.trim().slice(0, 1500), title: a.title?.trim().slice(0, 120) || cur.title, tags: a.tags?.map((t) => t.trim().toLowerCase()).filter(Boolean).slice(0, 16) ?? cur.tags, source: "owner" };
  const item = voiceItemSchema.parse({ ...cur, ...patch, updatedAt: now.toISOString() });
  return { ...p, items: p.items.map((x, i) => (i === idx ? item : x)) };
}

/** A new owner-written item (OC-* ref optional). Owner-written means confirmed; aspirations are labelled as such. */
export function addPersonalItem(p: VoiceProfile, input: { kind: VoiceItem["kind"]; text: string; title?: string; tags?: string[]; ref?: string; certainty?: VoiceCertainty; evidenceIds?: string[] }, now = new Date()): VoiceProfile {
  const text = input.text.trim();
  const certainty = input.certainty ?? (input.kind === "aspiration" || input.kind === "learning" ? "confirmed_aspiration" : "confirmed_fact");
  const item = voiceItemSchema.parse({
    id: `pi-${createHash("sha256").update(`${input.ref ?? ""}|${text}`).digest("hex").slice(0, 10)}`,
    kind: input.kind, text, title: input.title, tags: input.tags?.map((t) => t.toLowerCase()), ref: input.ref, certainty,
    status: certainty === "supported_interpretation" || certainty === "unconfirmed_inference" ? "unconfirmed" : "owner_confirmed",
    scope: "reusable", scopeKey: null, evidenceIds: input.evidenceIds ?? [], source: "owner", updatedAt: now.toISOString(),
  });
  return { ...p, items: [...p.items.filter((i) => i.id !== item.id && (!item.ref || i.ref !== item.ref)), item] };
}
