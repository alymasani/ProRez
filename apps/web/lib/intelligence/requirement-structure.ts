/**
 * What a posting requirement is made of (qualification-v3.2). Pure.
 *
 * "Version control, i.e. Git", "a testing framework such as Jest or Cypress" and "one language (Python, Java)" each ask
 * for ONE capability and give examples; "Linux and SQL" asks for two. Scoring every word group as its own requirement
 * reported the general term as missing whenever the evidence used other words for it.
 */
import { conceptIds, isGeneralConcept, satisfiers } from "../ats/taxonomy";

export interface RequirementPart { label: string; terms: string[][]; /** Members are examples of the general term, not a closed list. */ open: boolean }

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const at = (text: string, term: string) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(term)}(?![\\p{L}\\p{N}])`, "iu").exec(text)?.index ?? -1;
const EXAMPLE = /^[^.;]{0,30}?(?:\bsuch as\b|\blike\b|\be\.?\s?g\b\.?|\bi\.?\s?e\b\.?|\bfor example\b|\()[^.;]{0,20}$/i;

/**
 * A term that names one specific thing (a product, language, protocol, employer programme) rather than describing a
 * capability. The evidence must name it, or something curated as equivalent; a model's judgement alone never does.
 */
export function isNamedTerm(term: string, text = ""): boolean {
  const ids = conceptIds(term);
  if (ids.length) return ids.some((id) => !isGeneralConcept(id));
  const ws = text.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  const titleCase = ws.length >= 5 && ws.filter((w) => /^\p{Lu}/u.test(w)).length / ws.length > 0.6;
  const first = ws[0]?.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
  return term.split(/\s+/).some((w) => /\p{Lu}.*\p{Lu}|\d/u.test(w) || (!titleCase && /^\p{Lu}/u.test(w) && w.toLowerCase() !== first));
}

export function requirementParts(text: string, alternatives: readonly string[][], strong: readonly string[]): RequirementPart[] {
  // Two alternative lists joined only by "or" are one list.
  const groups: string[][] = [];
  for (const g of alternatives) {
    const prev = groups.at(-1);
    const end = prev ? Math.max(...prev.map((t) => { const i = at(text, t); return i < 0 ? -1 : i + t.length; })) : -1;
    const starts = g.map((t) => at(text, t)).filter((i) => i >= 0);
    if (prev && end >= 0 && starts.length && Math.min(...starts) > end && /^[\s,]*or\s+(?:an?\s+)?$/i.test(text.slice(end, Math.min(...starts)))) prev.push(...g);
    else groups.push([...g]);
  }
  const members = [...groups.map((g) => ({ terms: g, used: false })), ...strong.filter((t) => isNamedTerm(t, text)).map((t) => ({ terms: [t], used: false }))];
  const heads = strong.filter((t) => !isNamedTerm(t, text));
  const parts: RequirementPart[] = [];
  for (const h of heads) {
    const i = at(text, h);
    const head = conceptIds(h);
    let open = false;
    const mine = members.filter((m) => {
      if (m.used) return false;
      const starts = m.terms.map((t) => at(text, t)).filter((x) => x >= 0);
      const example = i >= 0 && starts.length > 0 && Math.min(...starts) >= i + h.length && EXAMPLE.test(text.slice(i + h.length, Math.min(...starts)));
      const kindOf = head.some((c) => satisfiers(c).some((s) => s.confidence >= 0.85 && m.terms.some((t) => conceptIds(t).includes(s.id))));
      if (example) open = true;
      return example || kindOf;
    });
    for (const m of mine) m.used = true;
    // Later examples in the same list ("such as A, B") were extracted as separate names: they follow the first one directly.
    if (open) for (const m of members) if (!m.used) {
      const starts = m.terms.map((t) => at(text, t)).filter((x) => x >= 0);
      const ends = mine.flatMap((x) => x.terms.map((t) => { const p = at(text, t); return p < 0 ? -1 : p + t.length; }));
      if (starts.length && ends.some((e) => e >= 0 && Math.min(...starts) > e && /^[\s,]*(?:or\s+)?$/i.test(text.slice(e, Math.min(...starts))))) { m.used = true; mine.push(m); }
    }
    const names = mine.flatMap((m) => m.terms);
    parts.push({ label: names.length ? `${h} (${names.join(" or ")})` : h, terms: [[h, ...names]], open });
  }
  return [...members.filter((m) => !m.used).map((m) => ({ label: m.terms.join(" or "), terms: [m.terms], open: false })), ...parts];
}
