/**
 * One Projects format per résumé (owner rule): every project has one bullet, or every project has two or more. Never mixed.
 * Generation chooses the format; this module holds the rule for everything that happens afterwards (tailoring proposals,
 * accepted suggestions, page fitting, corrective passes). Deterministic, no model call, nothing invented.
 */
import type { Bullet, ResumeContent, ResumeEntry } from "./content";
import type { Evidence } from "./master";

export type ProjectFormat = "single" | "multi" | "mixed" | "none";

export function projectFormat(content: Pick<ResumeContent, "entries">): ProjectFormat {
  const sizes = content.entries.filter((e) => e.section === "projects" && e.bullets.length).map((e) => e.bullets.length);
  if (!sizes.length) return "none";
  return sizes.every((n) => n === 1) ? "single" : sizes.every((n) => n > 1) ? "multi" : "mixed";
}

/** What the owner locked or typed is never removed. */
const owned = (b: Bullet) => !!b.locked || b.origin === "manual";
const facts = (b: Pick<Bullet, "sourceIds">) => b.sourceIds.filter((s) => !s.startsWith("exp:"));
const STARTS_WITH_VERB = /^(?:[A-Z][a-z]+(?:ed|ing)|Built|Led|Wrote|Ran|Won|Made|Taught)\b/;

/** A second bullet for a one-bullet project: one it had before the edit, else a verified fact word for word. */
function secondBullet(e: ResumeEntry, base: ResumeContent | null, evidence: Pick<Evidence, "experiences"> | null): Bullet | null {
  const used = new Set(e.bullets.flatMap(facts));
  const fresh = (b: Pick<Bullet, "sourceIds">) => facts(b).length > 0 && facts(b).every((s) => !used.has(s));
  const before = base?.entries.find((x) => x.experienceId === e.experienceId)?.bullets.find((b) => fresh(b) && !e.bullets.some((y) => y.id === b.id));
  if (before) return before;
  const a = evidence?.experiences.find((x) => x.id === e.experienceId)?.accomplishments
    .find((x) => !x.archived && x.verification === "verified" && !used.has(x.id) && x.text.length >= 20 && x.text.length <= 320 && STARTS_WITH_VERB.test(x.text));
  return a ? { id: `b-${a.id}`.slice(0, 80), text: a.text, sourceIds: [a.id], origin: "master" } : null;
}

/**
 * Returns `content` with one Projects format. An edit keeps the format the résumé had (`base`): a multi-bullet résumé gets
 * the short project raised, any other mix keeps each project's first (strongest) bullet. Left as it is only when the owner
 * locked or typed the bullets that cause the mix.
 */
export function unifyProjectFormat(content: ResumeContent, opts: { base?: ResumeContent | null; evidence?: Pick<Evidence, "experiences"> | null } = {}): ResumeContent {
  if (projectFormat(content) !== "mixed") return content;
  const base = opts.base ?? null, evidence = opts.evidence ?? null;
  const map = (f: (e: ResumeEntry) => ResumeEntry | null): ResumeContent | null => {
    const entries = content.entries.map((e) => (e.section === "projects" ? f(e) : e));
    return entries.some((e) => !e) ? null : { ...content, entries: entries as ResumeEntry[] };
  };
  const multi = () => map((e) => {
    if (e.bullets.length !== 1) return e;
    const extra = e.locked ? null : secondBullet(e, base, evidence);
    return extra ? { ...e, bullets: [...e.bullets, extra] } : null;
  });
  const single = () => map((e) => {
    if (e.bullets.length < 2) return e;
    const keep = e.bullets.filter(owned);
    if (e.locked || keep.length > 1) return null;
    return { ...e, bullets: [keep[0] ?? e.bullets[0]] };
  });
  return (base && projectFormat(base) === "multi" ? multi() ?? single() : single() ?? multi()) ?? content;
}
