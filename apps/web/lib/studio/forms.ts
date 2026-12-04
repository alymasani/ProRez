/**
 * Form → document content for the manual editors and proposal review (pure,
 * testable). Fields are named by the Studio pages; unknown ids are ignored, so
 * a tampered form can only reference the owner's own evidence.
 */
import { randomUUID } from "node:crypto";
import type { LetterContent, ResumeContent, ResumeEntry } from "./content";
import { entryFromExperience, words, type Evidence } from "./master";
import { parseSkillsText, type Decision, type Proposal } from "./proposals";

type Form = { get(name: string): FormDataEntryValue | null; getAll(name: string): FormDataEntryValue[]; has(name: string): boolean };
const str = (v: FormDataEntryValue | null) => (typeof v === "string" ? v : "");
const newId = () => `b-${randomUUID().slice(0, 8)}`;

/** Share of a source's significant words still present in edited text. */
export function coverage(source: string, text: string): number {
  const a = words(source), b = words(text);
  if (!a.size) return 0;
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n / a.size;
}

/** After a manual edit, keep only the citations whose content is still substantially in the text. */
export function pruneSources(text: string, sourceIds: readonly string[], evidence: Evidence): string[] {
  const byId = new Map(evidence.experiences.flatMap((x) => x.accomplishments.map((a) => [a.id, a.text] as const)));
  return sourceIds.filter((id) => id.startsWith("exp:") || coverage(byId.get(id) ?? "", text) >= 0.4);
}

export function resumeFromForm(base: ResumeContent, form: Form, evidence: Evidence): ResumeContent {
  const next: ResumeContent = structuredClone(base);
  if (form.has("summary")) {
    const text = str(form.get("summary")).trim().slice(0, 1200);
    next.summary = text === base.summary.text ? base.summary : { text, sourceIds: base.summary.sourceIds, origin: "manual" };
    next.sectionOrder = text ? (next.sectionOrder.includes("summary") ? next.sectionOrder : ["summary", ...next.sectionOrder]) : next.sectionOrder.filter((s) => s !== "summary");
  }
  if (form.has("pageLimit")) next.pageLimit = str(form.get("pageLimit")) === "2" ? 2 : 1;
  if (form.has("skills")) next.skills = parseSkillsText(str(form.get("skills")));
  if (form.has("awardsShown")) {
    const chosen = new Set(form.getAll("award").map(str));
    next.awards = evidence.awards.map((a) => a.text).filter((t) => chosen.has(t)).slice(0, 10);
  }
  const locksShown = form.has("locksShown");
  if (locksShown) {
    next.locks = {
      summary: form.has("lock:summary") || undefined,
      skills: form.has("lock:skills") || undefined,
      order: form.has("lock:order") || undefined,
    };
    if (!next.locks.summary && !next.locks.skills && !next.locks.order) delete next.locks;
  }
  const experiences = new Map(evidence.experiences.map((x) => [x.id, x]));
  const accomplishments = new Map(evidence.experiences.flatMap((x) => x.accomplishments.map((a) => [a.id, { a, x }] as const)));
  const entries: (ResumeEntry & { rank: number })[] = [];
  base.entries.forEach((entry, index) => {
    const id = entry.experienceId;
    if (!form.has(`present:${id}`)) { entries.push({ ...entry, rank: index }); return; }
    if (!form.has(`inc:${id}`)) return;
    const bullets = entry.bullets.flatMap((b) => {
      if (!form.has(`bi:${id}:${b.id}`)) return [];
      const text = str(form.get(`bt:${id}:${b.id}`)).replace(/\s+/g, " ").trim().slice(0, 600);
      if (!text) return [];
      const locked = locksShown ? form.has(`lockb:${id}:${b.id}`) : b.locked;
      const baseBullet = text === b.text ? b : { ...b, text, sourceIds: pruneSources(text, b.sourceIds, evidence), origin: "manual" as const };
      return [locked ? { ...baseBullet, locked: true } : (() => { const { locked: _l, ...rest } = baseBullet; void _l; return rest; })()];
    });
    for (const accId of form.getAll(`addacc:${id}`).map(str)) {
      const hit = accomplishments.get(accId);
      if (hit && hit.x.id === id && !bullets.some((b) => b.sourceIds.includes(accId))) bullets.push({ id: newId(), text: hit.a.text, sourceIds: [accId], origin: "master" });
    }
    for (const line of str(form.get(`newb:${id}`)).split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 6)) bullets.push({ id: newId(), text: line.slice(0, 600), sourceIds: [], origin: "manual" });
    const rank = Number.parseFloat(str(form.get(`ord:${id}`)));
    const entryLocked = locksShown ? form.has(`locke:${id}`) : entry.locked;
    const updated: ResumeEntry & { rank: number } = { ...entry, bullets: bullets.slice(0, 12), rank: Number.isFinite(rank) ? rank : index };
    if (entryLocked) updated.locked = true;
    else delete updated.locked;
    entries.push(updated);
  });
  for (const expId of form.getAll("addexp").map(str)) {
    const x = experiences.get(expId);
    if (!x || entries.some((e) => e.experienceId === expId)) continue;
    const usable = x.accomplishments.filter((a) => !a.archived && a.verification !== "unverified").slice(0, 4);
    const entry = entryFromExperience(x, usable);
    if (entry) entries.push({ ...entry, rank: 1000 + entries.length });
  }
  const sectionRank = { experience: 0, projects: 1, education: 2 } as const;
  next.entries = entries.sort((a, b) => sectionRank[a.section] - sectionRank[b.section] || a.rank - b.rank).map((e) => { const { rank, ...entry } = e; void rank; return entry; });
  return next;
}

export function letterFromForm(base: LetterContent, form: Form, evidence?: Evidence): LetterContent {
  const next: LetterContent = structuredClone(base);
  const take = (name: string, max: number, fallback: string) => (form.has(name) ? str(form.get(name)).trim().slice(0, max) : fallback);
  next.greeting = take("greeting", 120, base.greeting) || base.greeting;
  next.closing = take("closing", 60, base.closing) || base.closing;
  next.signature = take("signature", 120, base.signature);
  if (form.has("recipientLines")) next.recipient = { ...base.recipient, lines: str(form.get("recipientLines")).split("\n").map((l) => l.trim().slice(0, 200)).filter(Boolean).slice(0, 4) };
  const paragraphs = base.paragraphs.flatMap((p, i) => {
    if (form.has(`pdel:${i}`)) return [];
    if (!form.has(`p:${i}`)) return [p];
    const text = str(form.get(`p:${i}`)).trim().slice(0, 2000);
    if (!text) return [];
    return [text === p.text ? p : { ...p, text, sourceIds: evidence ? pruneSources(text, p.sourceIds, evidence) : p.sourceIds, origin: "manual" as const }];
  });
  const added = str(form.get("pnew")).trim();
  if (added) paragraphs.push({ id: `p-${randomUUID().slice(0, 8)}`, text: added.slice(0, 2000), sourceIds: [], origin: "manual" });
  next.paragraphs = paragraphs.length ? paragraphs.slice(0, 8) : base.paragraphs;
  return next;
}

export function decisionsFromForm(proposal: Proposal, form: Form): Record<string, Decision> {
  const out: Record<string, Decision> = {};
  for (const c of proposal.changes) {
    const accept = str(form.get(`acc:${c.id}`)) === "accept";
    const d: Decision = { accept };
    if (c.items) d.items = c.items.map((item, i) => ({ accept: form.has(`it:${c.id}:${i}`), text: form.has(`tx:${c.id}:${i}`) ? str(form.get(`tx:${c.id}:${i}`)).replace(/\s+/g, " ").trim() : item.text }));
    if (c.type === "summary" && form.has(`sum:${c.id}`)) d.text = str(form.get(`sum:${c.id}`));
    if (c.type === "skills" && form.has(`sk:${c.id}`)) d.skillsText = str(form.get(`sk:${c.id}`));
    out[c.id] = d;
  }
  return out;
}
