/**
 * Structured résumé revision operations (Resume Intelligence 2.0, M7). Every
 * operation targets stable ids (bullet ids, experience ids), never text
 * matching. Application is pure and deterministic, so the client can preview
 * exactly what the server will save. Locked content is never changed.
 *
 * Client-safe: type-only imports from modules that use node:*.
 */
import type { Bullet, LetterContent, ResumeContent, ResumeEntry, ResumeSection } from "../studio/content";

export interface SourcedText { text: string; sourceIds: string[] }

export type ResumeOp =
  | { op: "replace_bullet"; bulletId: string; text: string; sourceIds: string[] }
  | { op: "add_bullet"; experienceId: string; afterBulletId: string | null; text: string; sourceIds: string[] }
  | { op: "remove_bullet"; bulletId: string }
  | { op: "merge_bullets"; bulletIds: string[]; text: string; sourceIds: string[] }
  | { op: "reorder_bullets"; experienceId: string; bulletIds: string[] }
  | { op: "include_entry"; entry: Omit<ResumeEntry, "bullets">; bullets: SourcedText[]; afterExperienceId: string | null }
  | { op: "remove_entry"; experienceId: string }
  | { op: "reorder_entries"; section: "experience" | "projects"; experienceIds: string[] }
  | { op: "reorder_sections"; order: ResumeSection[] }
  | { op: "update_skills"; skills: ResumeContent["skills"] }
  | { op: "replace_summary"; text: string; sourceIds: string[] };

export type OpKind = ResumeOp["op"];

/** Keys an operation touches; two recommendations whose keys intersect conflict. */
export function opTargets(o: ResumeOp, content: ResumeContent): string[] {
  switch (o.op) {
    case "replace_bullet": case "remove_bullet": return [`bullet:${o.bulletId}`];
    case "merge_bullets": return o.bulletIds.map((b) => `bullet:${b}`);
    case "add_bullet": return [`entry-bullets-add:${o.experienceId}:${o.afterBulletId ?? "end"}`];
    case "reorder_bullets": return [`entry-bullet-order:${o.experienceId}`, ...o.bulletIds.map((b) => `bullet-pos:${b}`)];
    // Adding one entry and removing another in the same section is a coherent replacement, not a conflict: membership
    // keys clash only with a reorder of that section (which must list the exact members), and an insertion anchored
    // after an entry clashes with removing that entry.
    case "include_entry": return [`entry:${o.entry.experienceId}`, `entry-member:${o.entry.section}`, ...(o.afterExperienceId ? [`entry:${o.afterExperienceId}`] : [])];
    case "remove_entry": return [`entry:${o.experienceId}`, ...(content.entries.find((e) => e.experienceId === o.experienceId)?.bullets.map((b) => `bullet:${b.id}`) ?? []), `entry-member:${content.entries.find((e) => e.experienceId === o.experienceId)?.section ?? "?"}`];
    case "reorder_entries": return [`entry-order:${o.section}`];
    case "reorder_sections": return ["sections"];
    case "update_skills": return ["skills"];
    case "replace_summary": return ["summary"];
  }
}

export interface ApplyResult { ok: boolean; content: ResumeContent; errors: string[]; applied: number }

let counter = 0;
const newBulletId = () => `b-${Date.now().toString(36).slice(-4)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * Applies operations in order to a copy of `content`. An operation that
 * targets missing or locked content is skipped and reported; with
 * `strict`, any error fails the whole batch (the server uses strict).
 */
export function applyOperations(content: ResumeContent, ops: readonly ResumeOp[], opts: { strict?: boolean; idFactory?: () => string } = {}): ApplyResult {
  const next: ResumeContent = structuredClone(content);
  const errors: string[] = [];
  const mkId = opts.idFactory ?? newBulletId;
  let applied = 0;
  const findBullet = (id: string) => {
    for (const e of next.entries) { const i = e.bullets.findIndex((b) => b.id === id); if (i >= 0) return { e, i }; }
    return null;
  };
  const bulletFrom = (t: SourcedText, origin: Bullet["origin"] = "ai"): Bullet => ({ id: mkId(), text: t.text.trim().slice(0, 600), sourceIds: t.sourceIds.slice(0, 8), origin });
  for (const o of ops) {
    const fail = (msg: string) => { errors.push(`${o.op}: ${msg}`); };
    switch (o.op) {
      case "replace_bullet": {
        const f = findBullet(o.bulletId);
        if (!f) { fail("bullet not found (the document changed)"); break; }
        if (f.e.locked || f.e.bullets[f.i].locked) { fail("bullet is locked"); break; }
        if (!o.text.trim()) { fail("empty text"); break; }
        f.e.bullets[f.i] = { ...f.e.bullets[f.i], text: o.text.trim().slice(0, 600), sourceIds: o.sourceIds.length ? o.sourceIds.slice(0, 8) : f.e.bullets[f.i].sourceIds, origin: "ai" };
        applied++; break;
      }
      case "add_bullet": {
        const e = next.entries.find((x) => x.experienceId === o.experienceId);
        if (!e) { fail("entry not found"); break; }
        if (e.locked) { fail("entry is locked"); break; }
        if (!o.sourceIds.length) { fail("an added bullet needs evidence"); break; }
        if (e.bullets.length >= 12) { fail("entry already has 12 bullets"); break; }
        const at = o.afterBulletId ? e.bullets.findIndex((b) => b.id === o.afterBulletId) + 1 : e.bullets.length;
        if (o.afterBulletId && at === 0) { fail("anchor bullet not found"); break; }
        e.bullets.splice(at, 0, bulletFrom(o));
        applied++; break;
      }
      case "remove_bullet": {
        const f = findBullet(o.bulletId);
        if (!f) { fail("bullet not found (the document changed)"); break; }
        if (f.e.locked || f.e.bullets[f.i].locked) { fail("bullet is locked"); break; }
        f.e.bullets.splice(f.i, 1);
        applied++; break;
      }
      case "merge_bullets": {
        if (new Set(o.bulletIds).size !== o.bulletIds.length || o.bulletIds.length < 2) { fail("merge needs two or more distinct bullets"); break; }
        const found = o.bulletIds.map(findBullet);
        if (found.some((f) => !f)) { fail("a bullet to merge was not found"); break; }
        const entries = new Set(found.map((f) => f!.e.experienceId));
        if (entries.size !== 1) { fail("can only merge bullets within one entry"); break; }
        const e = found[0]!.e;
        if (e.locked || found.some((f) => e.bullets[f!.i].locked)) { fail("a bullet is locked"); break; }
        const first = Math.min(...found.map((f) => f!.i));
        const sources = o.sourceIds.length ? o.sourceIds : [...new Set(found.flatMap((f) => e.bullets[f!.i].sourceIds))];
        const keepIds = new Set(o.bulletIds);
        const merged = bulletFrom({ text: o.text, sourceIds: sources });
        e.bullets = e.bullets.flatMap((b, i) => (i === first ? [merged] : keepIds.has(b.id) ? [] : [b]));
        applied++; break;
      }
      case "reorder_bullets": {
        const e = next.entries.find((x) => x.experienceId === o.experienceId);
        if (!e) { fail("entry not found"); break; }
        if (e.locked || e.bullets.some((b) => b.locked)) { fail("entry has locked bullets"); break; }
        const have = new Set(e.bullets.map((b) => b.id));
        if (have.size !== e.bullets.length || new Set(o.bulletIds).size !== o.bulletIds.length || o.bulletIds.length !== have.size || o.bulletIds.some((b) => !have.has(b))) { fail("order does not match the entry's bullets"); break; }
        e.bullets = o.bulletIds.map((id) => e.bullets.find((b) => b.id === id)!);
        applied++; break;
      }
      case "include_entry": {
        if (next.entries.some((x) => x.experienceId === o.entry.experienceId)) { fail("entry already included"); break; }
        if (!o.bullets.length || o.bullets.some((b) => !b.sourceIds.length)) { fail("an included entry needs evidenced bullets"); break; }
        const entry: ResumeEntry = { ...o.entry, bullets: o.bullets.map((b) => bulletFrom(b)) };
        const after = o.afterExperienceId ? next.entries.findIndex((x) => x.experienceId === o.afterExperienceId) : -1;
        const lastOfSection = next.entries.map((x) => x.section).lastIndexOf(entry.section);
        next.entries.splice(after >= 0 ? after + 1 : lastOfSection >= 0 ? lastOfSection + 1 : next.entries.length, 0, entry);
        if (!next.sectionOrder.includes(entry.section)) next.sectionOrder = [...next.sectionOrder, entry.section];
        applied++; break;
      }
      case "remove_entry": {
        const e = next.entries.find((x) => x.experienceId === o.experienceId);
        if (!e) { fail("entry not found"); break; }
        if (e.locked || e.bullets.some((b) => b.locked)) { fail("entry is locked"); break; }
        next.entries = next.entries.filter((x) => x !== e);
        applied++; break;
      }
      case "reorder_entries": {
        if (next.locks?.order) { fail("order is locked"); break; }
        const inSection = next.entries.filter((x) => x.section === o.section);
        const have = new Set(inSection.map((x) => x.experienceId));
        // Exactly a permutation: no repeated ids (which would drop an entry) and no duplicate entries in the section.
        if (have.size !== inSection.length || new Set(o.experienceIds).size !== o.experienceIds.length || o.experienceIds.length !== have.size || o.experienceIds.some((x) => !have.has(x))) { fail("order does not match the section's entries"); break; }
        const byId = new Map(inSection.map((x) => [x.experienceId, x]));
        let k = 0;
        next.entries = next.entries.map((x) => (x.section === o.section ? byId.get(o.experienceIds[k++]) ?? x : x));
        applied++; break;
      }
      case "reorder_sections": {
        if (next.locks?.order) { fail("order is locked"); break; }
        if (new Set(o.order).size !== o.order.length || !o.order.length) { fail("invalid section order"); break; }
        const missing = next.sectionOrder.filter((s) => !o.order.includes(s));
        // Reordering never brings in a section the résumé does not have.
        next.sectionOrder = [...o.order.filter((s) => next.sectionOrder.includes(s)), ...missing];
        applied++; break;
      }
      case "update_skills": {
        if (next.locks?.skills) { fail("skills are locked"); break; }
        const skills = o.skills.map((g) => ({ group: g.group.trim().slice(0, 60), items: [...new Set(g.items.map((i) => i.trim().slice(0, 60)).filter(Boolean))].slice(0, 30) })).filter((g) => g.group && g.items.length).slice(0, 8);
        if (!skills.length) { fail("no skills left"); break; }
        next.skills = skills;
        applied++; break;
      }
      case "replace_summary": {
        if (next.locks?.summary) { fail("summary is locked"); break; }
        // Owner format: no Summary. A review may improve one the owner already has, never introduce one.
        if (!content.summary.text.trim()) { fail("this résumé has no Summary section, and a review cannot add one"); break; }
        next.summary = { text: o.text.trim().slice(0, 1200), sourceIds: o.sourceIds.slice(0, 20), origin: "ai" };
        if (next.summary.text && !next.sectionOrder.includes("summary")) next.sectionOrder = ["summary", ...next.sectionOrder];
        applied++; break;
      }
    }
  }
  // Structural invariant: every entry present once per section and every bullet present; otherwise refuse the whole edit.
  const seen = new Set<string>();
  if (next.entries.some((e) => !e || !Array.isArray(e.bullets) || e.bullets.some((b) => !b) || seen.size === seen.add(`${e.section}:${e.experienceId}`).size)) {
    return { ok: false, content, errors: [...errors, "the edit would leave the résumé structure inconsistent"], applied: 0 };
  }
  if (opts.strict && errors.length) return { ok: false, content, errors, applied: 0 };
  return { ok: errors.length === 0, content: next, errors, applied };
}

/** Pairs of recommendation ids whose operations touch the same content. */
export function findConflicts(recs: readonly { id: string; operations: readonly ResumeOp[] }[], content: ResumeContent): Map<string, string[]> {
  const keys = recs.map((r) => ({ id: r.id, keys: new Set(r.operations.flatMap((o) => opTargets(o, content))) }));
  const out = new Map<string, string[]>();
  for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
    const clash = (a: Set<string>, b: Set<string>) => [...a].some((k) => (k.startsWith("entry-member:") ? false : b.has(k)) || (k.startsWith("entry-order:") && b.has(`entry-member:${k.slice(12)}`)));
    if (clash(keys[i].keys, keys[j].keys) || clash(keys[j].keys, keys[i].keys)) {
      out.set(keys[i].id, [...(out.get(keys[i].id) ?? []), keys[j].id]);
      out.set(keys[j].id, [...(out.get(keys[j].id) ?? []), keys[i].id]);
    }
  }
  return out;
}

/** Human-readable before/after of one operation against `content` (for previews). */
export function describeOp(o: ResumeOp, content: ResumeContent): { label: string; before: string[]; after: string[] } {
  const bullet = (id: string) => content.entries.flatMap((e) => e.bullets).find((b) => b.id === id)?.text ?? "(missing bullet)";
  const entry = (id: string) => content.entries.find((e) => e.experienceId === id);
  const entryName = (id: string) => { const e = entry(id); return e ? `${e.title}${e.organization ? ` — ${e.organization}` : ""}` : "(missing entry)"; };
  switch (o.op) {
    case "replace_bullet": return { label: "Rewrite bullet", before: [bullet(o.bulletId)], after: [o.text] };
    case "add_bullet": return { label: `Add bullet to ${entryName(o.experienceId)}`, before: [], after: [o.text] };
    case "remove_bullet": return { label: "Remove bullet", before: [bullet(o.bulletId)], after: [] };
    case "merge_bullets": return { label: "Merge bullets", before: o.bulletIds.map(bullet), after: [o.text] };
    case "reorder_bullets": return { label: `Reorder bullets in ${entryName(o.experienceId)}`, before: entry(o.experienceId)?.bullets.map((b) => b.text) ?? [], after: o.bulletIds.map(bullet) };
    case "include_entry": return { label: `Add ${o.entry.title}${o.entry.organization ? ` — ${o.entry.organization}` : ""}`, before: [], after: o.bullets.map((b) => b.text) };
    case "remove_entry": return { label: `Remove ${entryName(o.experienceId)}`, before: entry(o.experienceId)?.bullets.map((b) => b.text) ?? [], after: [] };
    case "reorder_entries": return { label: `Reorder ${o.section}`, before: content.entries.filter((e) => e.section === o.section).map((e) => entryName(e.experienceId)), after: o.experienceIds.map(entryName) };
    case "reorder_sections": return { label: "Reorder sections", before: content.sectionOrder, after: o.order };
    case "update_skills": return { label: "Update skills", before: content.skills.map((g) => `${g.group}: ${g.items.join(", ")}`), after: o.skills.map((g) => `${g.group}: ${g.items.join(", ")}`) };
    case "replace_summary": return { label: "Rewrite summary", before: content.summary.text ? [content.summary.text] : [], after: [o.text] };
  }
}

/** Applies selected recommendations together; refuses conflicting selections. Pure: the server and the preview use the same code. */
export function applyRecommendations(content: ResumeContent, recs: readonly { id: string; title: string; operations: readonly ResumeOp[]; conflictsWith: readonly string[] }[], selected: readonly string[], opts: { strict?: boolean; idFactory?: () => string } = {}): { ok: boolean; content: ResumeContent; errors: string[] } {
  const chosen = recs.filter((r) => selected.includes(r.id));
  const ids = new Set(chosen.map((r) => r.id));
  const clashing = [...new Set(chosen.flatMap((r) => r.conflictsWith.filter((c) => ids.has(c)).flatMap((c) => [r.id, c])))];
  if (clashing.length) return { ok: false, content, errors: [`These recommendations edit the same content; choose one: ${clashing.map((id) => recs.find((r) => r.id === id)?.title ?? id).join(" / ")}.`] };
  const ops = chosen.flatMap((r) => r.operations);
  if (!ops.length) return { ok: false, content, errors: ["The selected recommendations have no automatic edits."] };
  const r = applyOperations(content, ops, opts);
  return { ok: r.ok, content: r.ok ? r.content : content, errors: r.errors };
}

// ---------------------------------------------------------------------------
// Cover letter operations
// ---------------------------------------------------------------------------

export type LetterOp =
  | { op: "replace_paragraph"; paragraphId: string; text: string; sourceIds: string[] }
  | { op: "replace_sentence"; paragraphId: string; sentenceIndex: number; expected: string; text: string; sourceIds: string[] }
  | { op: "remove_paragraph"; paragraphId: string }
  | { op: "reorder_paragraphs"; paragraphIds: string[] };

/**
 * Sentence split shared by the reviewer's locators and sentence operations (must stay identical). Splits only at
 * whitespace after end punctuation, so a dot inside a word ("Next.js 16", "3.5") never loses text.
 */
export function splitSentences(text: string): string[] {
  const parts = text.split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean);
  return parts.length ? parts : [text];
}

export function letterOpTargets(o: LetterOp): string[] {
  // Any two edits of one paragraph conflict (sentence indexes shift); removal also changes the order.
  return o.op === "reorder_paragraphs" ? ["order"] : o.op === "remove_paragraph" ? [`p:${o.paragraphId}`, "order"] : [`p:${o.paragraphId}`];
}

export function applyLetterOperations(content: LetterContent, ops: readonly LetterOp[]): { ok: boolean; content: LetterContent; errors: string[] } {
  const next: LetterContent = structuredClone(content);
  const errors: string[] = [];
  for (const o of ops) {
    const i = "paragraphId" in o ? next.paragraphs.findIndex((p) => p.id === o.paragraphId) : -1;
    if ("paragraphId" in o && i < 0) { errors.push(`${o.op}: paragraph not found (the letter changed)`); continue; }
    if (o.op === "replace_paragraph") next.paragraphs[i] = { ...next.paragraphs[i], text: o.text.trim().slice(0, 2000), sourceIds: o.sourceIds.length ? o.sourceIds.slice(0, 12) : next.paragraphs[i].sourceIds, origin: "ai" };
    else if (o.op === "replace_sentence") {
      const parts = splitSentences(next.paragraphs[i].text);
      if (parts[o.sentenceIndex] !== o.expected) { errors.push("replace_sentence: the sentence changed since the review"); continue; }
      parts[o.sentenceIndex] = o.text.trim();
      next.paragraphs[i] = { ...next.paragraphs[i], text: parts.join(" ").slice(0, 2000), sourceIds: [...new Set([...next.paragraphs[i].sourceIds, ...o.sourceIds])].slice(0, 12), origin: "ai" };
    } else if (o.op === "remove_paragraph") {
      if (next.paragraphs.length <= 1) { errors.push("remove_paragraph: a letter needs at least one paragraph"); continue; }
      next.paragraphs.splice(i, 1);
    } else {
      const have = new Set(next.paragraphs.map((p) => p.id));
      if (o.paragraphIds.length !== have.size || o.paragraphIds.some((id) => !have.has(id))) { errors.push("reorder_paragraphs: order does not match the letter"); continue; }
      next.paragraphs = o.paragraphIds.map((id) => next.paragraphs.find((p) => p.id === id)!);
    }
  }
  return { ok: errors.length === 0, content: errors.length ? content : next, errors };
}

export function applyLetterRecommendations(content: LetterContent, recs: readonly { id: string; title: string; operations: readonly LetterOp[]; conflictsWith: readonly string[] }[], selected: readonly string[]) {
  const chosen = recs.filter((r) => selected.includes(r.id));
  const ids = new Set(chosen.map((r) => r.id));
  const clashing = [...new Set(chosen.flatMap((r) => r.conflictsWith.filter((c) => ids.has(c)).flatMap((c) => [r.id, c])))];
  if (clashing.length) return { ok: false, content, errors: [`These recommendations edit the same text; choose one: ${clashing.map((id) => recs.find((r) => r.id === id)?.title ?? id).join(" / ")}.`] };
  const ops = chosen.flatMap((r) => r.operations);
  if (!ops.length) return { ok: false, content, errors: ["The selected recommendations have no automatic edits."] };
  return applyLetterOperations(content, ops);
}
