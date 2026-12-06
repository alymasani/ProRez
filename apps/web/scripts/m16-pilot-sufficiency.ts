/**
 * Source sufficiency for the M16 pilot: is the code behind an expected accomplishment actually INSIDE the text that will be transmitted?
 * Identifier presence is not enough (a name in a comment or an import proves nothing), so each anchor is classified:
 *   complete   a definition whose whole body (balanced brackets, terminated statement) is inside the transmitted text
 *   cut        the definition starts but the transmitted text ends first (per-file byte/line cap)
 *   mentioned  the name appears (comment, import, usage) but no definition is transmitted
 *   absent     the name is not transmitted at all
 * An item is SUFFICIENT only when it has at least one transmitted path and every anchor is complete. This is a structural heuristic
 * (strings are blanked, template literals are approximated), not a proof that the model will understand the code.
 */
export type AnchorState = "complete" | "cut" | "mentioned" | "absent";
export interface GoldLike { id: string; title: string; paths: string[]; anchors: string[] }

const STRINGS = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`/g;

export function anchorState(text: string, name: string): AnchorState {
  if (!text.includes(name)) return "absent";
  const lines = text.split("\n");
  const def = new RegExp("^\\s*(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:async\\s+)?(?:function\\*?|const|let|class|interface|type|enum)\\s+" + name + "\\b");
  const at = lines.findIndex((l) => def.test(l));
  if (at < 0) return "mentioned";
  let depth = 0;
  for (let i = at; i < lines.length; i++) {
    for (const ch of lines[i].replace(STRINGS, "")) { if ("{([".includes(ch)) depth++; else if ("})]".includes(ch)) depth--; }
    if (depth <= 0 && /[;}]\s*$/.test(lines[i].trimEnd())) return "complete";
  }
  return "cut";
}

export interface ItemSufficiency { id: string; sufficient: boolean; /** sufficient = every anchor complete; partial = at least half complete (the rest is a measurable source-selection limitation); insufficient = otherwise */ tier: "sufficient" | "partial" | "insufficient"; anchors: [string, AnchorState][]; pathsSent: number }
export function sufficiency(items: readonly GoldLike[], transmitted: ReadonlyMap<string, string>): ItemSufficiency[] {
  return items.map((it) => {
    const text = it.paths.map((p) => transmitted.get(p) ?? "").join("\n");
    const anchors = it.anchors.map((a) => [a, anchorState(text, a)] as [string, AnchorState]);
    const pathsSent = it.paths.filter((p) => transmitted.has(p)).length;
    const done = anchors.filter(([, x]) => x === "complete").length;
    const sufficient = pathsSent > 0 && done === anchors.length;
    const tier = sufficient ? "sufficient" : pathsSent > 0 && done * 2 >= anchors.length && done > 0 ? "partial" : "insufficient";
    return { id: it.id, sufficient, tier, anchors, pathsSent };
  });
}
