/**
 * Master Skills classification (2026-12-21). Separates what a repository *declares* from what the owner can claim:
 *
 *   competency   a canonical engineering skill the ATS taxonomy knows (language, framework, practice, protocol…).
 *                The only kind that is proposed to the owner or counted as a skill.
 *   dependency   a recognisable library or tool with no taxonomy concept (kept in the raw inventory, internal only).
 *   tooling      build and lint plumbing that says nothing about what was built (webpack loaders, karma, tslint…).
 *
 * Aliases are de-duplicated before classification (shell → bash, @prisma → prisma, bcryptjs → bcrypt). Broader
 * competencies are derived only from code-level evidence and only through the taxonomy's hierarchical SATISFIES
 * relations (≥ 0.85) or a short, conservative map for test libraries: a dependency never becomes a competency by
 * name similarity, and a derived competency keeps `derivedFrom` so its basis stays visible.
 */
import { SATISFIES } from "../ats/taxonomy";
import { isTech } from "./signals";

export type SkillKind = "competency" | "dependency" | "tooling";

/** Raw names that mean the same thing as another id (applied to stored scans; no GitHub re-read needed). */
const TECH_ALIASES: Record<string, string> = {
  "tech:shell": "bash", "tech:sh": "bash", "tech:@prisma": "prisma", "tech:@deck.gl": "tech:deck.gl", "tech:bcryptjs": "tech:bcrypt",
  "tech:github.com/go-chi/chi/v5": "tech:chi", "tech:github.com/go-chi/cors": "tech:chi", "tech:github.com/golang-jwt/jwt/v5": "jwt",
  "tech:golang.org/x/oauth2": "tech:oauth2", "tech:google-auth-library": "tech:oauth2", "tech:rechart": "tech:recharts",
  "tech:react-script": "react", "tech:react-scripts": "react", "tech:@lucide": "tech:lucide", "tech:lucide-react": "tech:lucide",
  "tech:plotly.js-dist-min": "tech:plotly", "tech:pdfjs-dist": "tech:pdf.js", "tech:@fortawesome": "tech:font-awesome",
};

/** Names that are file names, CLI words or scan artefacts, never skills. */
const RAW_NOISE: ReadonlySet<string> = new Set(["package.json", "package-lock.json", "root", "regex", "save", "target-version", "proxy", "ek", "coverage", "invoke", "make"]);

/** Build, lint and dev-server plumbing (kept internally, never a skill). */
const TOOLING = /(?:-loader|-webpack-plugin|-plugin|-reporter|-launcher)$|^(?:karma|jasmine|protractor|codelyzer|tslint|typescript-eslint|zone\.js|uglify|portfinder|node-notifier|ora|semver|shelljs|serve-favicon|pdoc3|pipreqs|pyinstrument|snakeviz|asv|friendly-errors|optimize-css|extract-text|html-webpack|copy-webpack|vue-template-compiler|@angular-devkit|cython|toposort|mobile-detect|pug-cli|save|speedtest-cli|pyfiglet|portscan)(?:$|[-/])/;

/** Test libraries demonstrate testing practice when used in code the owner wrote. */
const IMPLIES: Record<string, readonly string[]> = {
  "tech:jest": ["unit-testing", "testing"], "tech:mocha": ["unit-testing", "testing"], "tech:vitest": ["unit-testing", "testing"],
  "tech:nunit-xunit": ["unit-testing", "testing"], "tech:testing-library": ["testing"], "tech:react-test-renderer": ["testing"],
  "tech:supertest": ["testing"], "tech:bdd": ["testing"],
};

/** Hierarchical parents the taxonomy says a skill demonstrates (≥ 0.85), plus the test-library map. */
export function impliedCompetencies(id: string): string[] {
  return [...new Set([...SATISFIES.filter(([from, , w]) => from === id && w >= 0.85).map(([, to]) => to), ...(IMPLIES[id] ?? [])])];
}

/** One id per skill: alias table first; null when the name is noise. */
export function dedupe(id: string): string | null {
  const aliased = TECH_ALIASES[id] ?? id;
  return isTech(aliased) && RAW_NOISE.has(aliased.slice(5)) ? null : aliased;
}

export function kindOf(id: string): SkillKind {
  if (!isTech(id)) return "competency";
  return TOOLING.test(id.slice(5)) ? "tooling" : "dependency";
}
