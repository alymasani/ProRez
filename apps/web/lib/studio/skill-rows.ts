/**
 * The owner's Technical Skills format (2026-12-23): Languages, Frameworks, Developer Tools and Libraries, the row with
 * the most items first, then Certifications when there are any. Rows are assigned here, not by the writer, so every résumé reads the same.
 * Practices and fields ("Automated testing", "Statistical analysis") are not tools and have no row; bullets show them.
 */
import type { ResumeContent } from "./content";

export const SKILL_ROWS = ["Languages", "Frameworks", "Developer Tools", "Libraries"] as const;
type Row = (typeof SKILL_ROWS)[number];
const CERTIFICATIONS = "Certifications";

const key = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");
const ROW_OF = new Map<string, Row>();
const put = (row: Row, names: string) => { for (const n of names.split("|")) ROW_OF.set(n, row); };
put("Languages", "javascript|typescript|python|go|golang|c|c++|c/c++|c#|rust|java|assembly|assembly language|risc-v assembly|sql|html|css|html/css|html5|css3|shell scripting|bash|powershell|kotlin|swift|r|matlab|ruby|php|scala|dart|vhdl|verilog|systemverilog");
put("Frameworks", "react|react.js|react native|next.js|vue|vue.js|angular|svelte|tailwind css|material-ui|node.js|express|express.js|flask|fastapi|django|spring boot|spring|.net|asp.net|winui 3|jpa|junit|pytest|selenium|playwright|vitest|jest|cypress|freertos|zephyr rtos|zephyr|ros|ros 2|wordpress|expo|flutter|apache spark");
put("Libraries", "pandas|numpy|matplotlib|scikit-learn|pytorch|tensorflow|keras|opencv|leaflet|recharts|prophet|prisma|prisma orm|zod|hamcrest|scipy|seaborn|shadcn/ui|zustand|nativewind");
put("Developer Tools", "continuous integration|infrastructure as code");

/** Named in the skills record but a practice, field or concept rather than something installed or written in. */
const CONCEPTS = new Set(("backend engineering|frontend engineering|programming languages|systems programming|concurrency|embedded systems|device drivers|microcontrollers|communication protocols|"
  + "real-time systems|networking|automation|cloud platforms|machine learning|agile development|agile|mvvm|jwt authentication|data structures|algorithms").split("|"));
const CONCEPT_ENDING = /\b(?:testing|analysis|analytics|design|engineering|fusion|calibration|filtering|scheduling|forecasting|modell?ing|development|integration|programming|methods?|principles|visuali[sz]ation|management|optimi[sz]ation|architecture|debugging|automation|systems)$/i;

/** The row for one skill, or null when it is a practice rather than a language, framework, tool or library. */
export function skillRow(name: string): Row | null {
  const k = key(name);
  const known = ROW_OF.get(k);
  if (known) return known;
  // Product names may end like a concept.
  if (/^(?:adobe|google) analytics$/.test(k)) return "Developer Tools";
  if (CONCEPTS.has(k) || CONCEPT_ENDING.test(k)) return null;
  return "Developer Tools";
}

/** Regroups skills into the owner's rows, keeping the given order inside each row. Names are never changed or added. */
export function toSkillRows(groups: ResumeContent["skills"]): ResumeContent["skills"] {
  const rows = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const g of groups) for (const item of g.items) {
    const k = key(item);
    if (!k || seen.has(k)) continue;
    const row = key(g.group) === "certifications" ? CERTIFICATIONS : skillRow(item);
    if (!row) continue;
    seen.add(k);
    rows.set(row, [...(rows.get(row) ?? []), item]);
  }
  // Longest row first; equal rows keep the usual order (the sort is stable).
  const ordered = SKILL_ROWS.filter((r) => rows.has(r)).sort((a, b) => rows.get(b)!.length - rows.get(a)!.length);
  return [...ordered, ...(rows.has(CERTIFICATIONS) ? [CERTIFICATIONS] : [])].map((group) => ({ group, items: rows.get(group)! }));
}
