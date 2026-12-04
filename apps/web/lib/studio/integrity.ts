/**
 * Locked content (Resume Studio, R32/R33). The owner can lock the summary,
 * the skills section, the section order, whole entries and single bullets.
 * Locks bind AI revisions only; the owner can still edit locked text by hand.
 *
 * `enforceLocks` is applied after every AI change set (proposal or patch) so a
 * locked item can never be changed, moved out of its entry or removed, even
 * if the model or a proposal tries; `lockViolations` reports what an
 * unenforced result would have changed (tests, validation reports).
 */
import type { Bullet, ResumeContent, ResumeEntry } from "./content";
import { formatDates, type Evidence } from "./master";

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export interface ProtectedViolation { location: string; field: "title" | "organization" | "dates"; expected: string; actual: string }

/** Checks protected fields (title, organization, dates) against the master evidence record. */
export function protectedFieldViolations(content: ResumeContent, evidence: Evidence): ProtectedViolation[] {
  const out: ProtectedViolation[] = [];
  for (const entry of content.entries) {
    const x = evidence.experiences.find((e) => e.id === entry.experienceId);
    if (!x) continue;
    const where = `${entry.section === "experience" ? "Experience" : entry.section === "projects" ? "Projects" : "Education"} › ${entry.title || entry.organization}`;
    if (![x.title, x.role ?? ""].some((t) => t && t === entry.title)) {
      out.push({ location: where, field: "title", expected: x.role || x.title, actual: entry.title });
    }
    if ((x.organization ?? "") !== entry.organization) {
      out.push({ location: where, field: "organization", expected: x.organization ?? "", actual: entry.organization });
    }
    const expectedDates = formatDates(x).trim();
    if (expectedDates && entry.dates.trim() !== expectedDates) {
      out.push({ location: where, field: "dates", expected: expectedDates, actual: entry.dates });
    }
  }
  return out;
}

export function isLockedEntry(e: ResumeEntry): boolean { return !!e.locked; }
export function hasLocks(c: ResumeContent): boolean {
  return !!(c.locks?.summary || c.locks?.skills || c.locks?.order || c.entries.some((e) => e.locked || e.bullets.some((b) => b.locked)));
}

/** Human-readable list of locked items the `after` version changed. Empty = locks respected. */
export function lockViolations(before: ResumeContent, after: ResumeContent): string[] {
  const out: string[] = [];
  if (before.locks?.summary && before.summary.text !== after.summary.text) out.push("Locked summary changed.");
  if (before.locks?.skills && !same(before.skills, after.skills)) out.push("Locked skills section changed.");
  if (before.locks?.order && !same(before.sectionOrder, after.sectionOrder)) out.push("Locked section order changed.");
  if (before.locks?.order) {
    const ids = (c: ResumeContent) => c.entries.map((e) => e.experienceId).filter((id) => after.entries.some((x) => x.experienceId === id) && before.entries.some((x) => x.experienceId === id));
    if (!same(ids(before), ids(after))) out.push("Locked entry order changed.");
  }
  for (const e of before.entries) {
    const a = after.entries.find((x) => x.experienceId === e.experienceId);
    const label = e.title || e.organization;
    if (e.locked) {
      if (!a) out.push(`Locked entry "${label}" removed.`);
      else if (!same(strip(e), strip(a))) out.push(`Locked entry "${label}" changed.`);
      continue;
    }
    for (const b of e.bullets.filter((x) => x.locked)) {
      const hit = a?.bullets.find((x) => x.id === b.id);
      if (!a || !hit) out.push(`Locked bullet removed from "${label}": "${b.text.slice(0, 60)}".`);
      else if (hit.text !== b.text) out.push(`Locked bullet changed in "${label}": "${b.text.slice(0, 60)}".`);
    }
  }
  return out;
}

const strip = (e: ResumeEntry) => ({ ...e, bullets: e.bullets.map((b) => ({ id: b.id, text: b.text, sourceIds: b.sourceIds })) });

/** Returns `after` with every locked item of `before` restored in place (pure). */
export function enforceLocks(before: ResumeContent, after: ResumeContent): ResumeContent {
  if (!hasLocks(before)) return after;
  const next: ResumeContent = structuredClone(after);
  next.locks = before.locks;
  if (before.locks?.summary) next.summary = before.summary;
  if (before.locks?.skills) next.skills = before.skills;
  if (before.locks?.order) next.sectionOrder = before.sectionOrder;
  before.entries.forEach((e, index) => {
    const lockedBullets = e.bullets.filter((b) => b.locked);
    if (!e.locked && !lockedBullets.length) return;
    const at = next.entries.findIndex((x) => x.experienceId === e.experienceId);
    if (at < 0) {
      // Removed by the AI: put it back near its original position within its section.
      const anchor = before.entries.slice(0, index).reverse().find((p) => next.entries.some((x) => x.experienceId === p.experienceId));
      const pos = anchor ? next.entries.findIndex((x) => x.experienceId === anchor.experienceId) + 1 : next.entries.findIndex((x) => x.section === e.section);
      next.entries.splice(pos < 0 ? next.entries.length : pos, 0, e);
      return;
    }
    next.entries[at] = e.locked ? e : { ...next.entries[at], bullets: keepLocked(e.bullets, next.entries[at].bullets) };
  });
  return next;
}

/** Puts each locked bullet back at its original index, unchanged; drops AI copies that duplicate its text. */
function keepLocked(original: readonly Bullet[], proposed: readonly Bullet[]): Bullet[] {
  const locked = original.map((b, i) => ({ b, i })).filter((x) => x.b.locked);
  const lockedIds = new Set(locked.map((x) => x.b.id));
  const lockedText = new Set(locked.map((x) => x.b.text.trim().toLowerCase()));
  const rest = proposed.filter((b) => !lockedIds.has(b.id) && !lockedText.has(b.text.trim().toLowerCase()));
  const out = [...rest];
  for (const { b, i } of locked) out.splice(Math.min(i, out.length), 0, b);
  return out.slice(0, 12);
}

/** True when an AI change targets something locked (used to hold such changes back before review). */
export function changeTouchesLock(base: ResumeContent, change: { type: string; experienceId?: string; section?: string }): boolean {
  if (change.type === "summary") return !!base.locks?.summary;
  if (change.type === "skills") return !!base.locks?.skills;
  const entry = change.experienceId ? base.entries.find((e) => e.experienceId === change.experienceId) : undefined;
  if (change.type === "exclude") return !!entry && (entry.locked || entry.bullets.some((b) => b.locked));
  if (change.type === "bullets") return !!entry?.locked;
  if (change.type === "order") return !!base.locks?.order;
  return false;
}
