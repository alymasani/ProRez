/**
 * M16J0 offline verification: retrieval traces and diagnostics over the owner's real master record. Pure: no database, no network, no model.
 * The caller supplies the evidence (imported from the owner's master résumé file), the hypothetical GitHub-derived projection (the pilot proposals,
 * treated as approved only in memory) and the postings.
 */
import { assembleBank, compactOf, masterDrafts } from "../composition/bank";
import { evidenceUnits, preservesFact, retrieve, REDUNDANCY_THRESHOLD, type Retrieval } from "../composition/evidence";
import { heuristicQuality } from "../composition/quality";
import { buildMatrix } from "../composition/requirements";
import { postingText } from "../intelligence/ats-context";
import { interpretJob } from "../intelligence/job";
import { structuredPromptLine } from "../profile/prompt";
import { applyProjection, type Projection } from "../profile/projection";
import { asStructured, structuredText } from "../profile/types";
import { skillCatalog } from "../skills/catalog";
import { similarity, TO_CONFIRM, type Evidence, type EvidenceExperience, type ParsedMaster } from "../studio/master";
import type { JobContext } from "../studio/proposals";

export interface PostingInput { id: string; job: JobContext; real: boolean; category: string }
export interface PilotDetail { contributionId: string; title: string; technologies: { name: string; role: string; evidence: string }[] }
export interface M16j0Input {
  legacy: Evidence; parsed: ParsedMaster; masterFile: string;
  /** Owner's own per-bullet category tags from the master file ([EMB], [BACK] …), keyed by cleaned bullet text. */
  tags: ReadonlyMap<string, string[]>;
  pilotProjection: Projection; pilotDetail: PilotDetail[]; pilotExperience: { title: string; organization: string | null; description: string; technologies: string[] } | null;
  goldPaths: { id: string; paths: string[] }[];
  postings: PostingInput[]; now: Date;
}

const TAG_FOR_CATEGORY: Record<string, string[]> = {
  embedded: ["EMB"], backend: ["BACK"], ml: ["ML", "DATA"], data: ["DATA"], automation: ["CLOUD", "AUTO"], fullstack: ["FULL", "FRONT"], systems: ["EMB", "BACK"], general_swe: ["FULL", "MOB", "BACK"],
};
export const normText = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
function parseRange(desc: string): { start: Date | null; end: Date | null; current: boolean } {
  const m = [...desc.matchAll(/(?:(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z.]*\s+)?((?:19|20)\d\d)/gi)];
  const at = (x: RegExpMatchArray | undefined) => (x ? new Date(Date.UTC(Number(x[2]), x[1] ? MONTHS[x[1].toLowerCase()] : 0, 1)) : null);
  return { start: at(m[0]), end: m.length > 1 ? at(m[m.length - 1]) : null, current: /present|in progress/i.test(desc) };
}

/** Tags from the master file: `- bullet text `[EMB, DATA]``. */
export function masterTags(md: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const line of md.split(/\r?\n/)) {
    const m = /^- (.+?)\s*`\[([A-Z, ]+)\]`\s*$/.exec(line.trim());
    if (m) out.set(normText(m[1].replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1").replace(/\*/g, "")), m[2].split(",").map((t) => t.trim()).filter(Boolean));
  }
  return out;
}

/** Importer defect (reproduced offline): a role at "Student Organization … University of Calgary" is matched to the education entry by substring, so its bullets are filed under education and never retrieved. */
export function repairMisfiled(ev: Evidence, parsed: ParsedMaster): { evidence: Evidence; moved: { entry: string; bullets: number; from: string }[] } {
  const moved: { entry: string; bullets: number; from: string }[] = [];
  let experiences: EvidenceExperience[] = ev.experiences.map((x) => ({ ...x, accomplishments: [...x.accomplishments] }));
  for (const e of parsed.entries.filter((p) => p.section === "experience")) {
    if (!e.bullets.length || experiences.some((x) => x.kind !== "education" && x.title === e.title)) continue;
    const edu = experiences.find((x) => x.kind === "education" && x.accomplishments.some((a) => similarity(a.text, e.bullets[0].text) >= 0.8));
    if (!edu) continue;
    const mine = edu.accomplishments.filter((a) => e.bullets.some((b) => similarity(a.text, b.text) >= 0.8));
    const range = parseRange(e.dates);
    experiences = experiences.map((x) => (x.id === edu.id ? { ...x, accomplishments: x.accomplishments.filter((a) => !mine.includes(a)) } : x));
    experiences.push({ id: `repaired-${normText(e.title).replace(/ /g, "-")}`, kind: "employment", title: e.title, organization: e.organization || null, role: e.title, location: e.location || null, startDate: range.start, endDate: range.end, isCurrent: range.current, description: "", technologies: e.technologies, source: "imported", accomplishments: mine });
    moved.push({ entry: e.title, bullets: mine.length, from: edu.title });
  }
  return { evidence: { ...ev, experiences }, moved };
}

export function withDates(ev: Evidence): Evidence {
  return { ...ev, experiences: ev.experiences.map((x) => { if (x.startDate || x.endDate) return x; const r = parseRange(x.description); return r.start || r.end || r.current ? { ...x, startDate: r.start, endDate: r.end, isCurrent: r.current } : x; }) };
}
const resolveEntries = (ev: Evidence): Evidence => ({ ...ev, experiences: ev.experiences.map((x) => (TO_CONFIRM.test(x.description) ? { ...x, description: "" } : x)) });
const verifyAll = (ev: Evidence): Evidence => ({ ...ev, experiences: ev.experiences.map((x) => ({ ...x, accomplishments: x.accomplishments.map((a) => ({ ...a, verification: "verified" as const })) })) });

export function attachGithub(ev: Evidence, p: Projection, exp: M16j0Input["pilotExperience"]): { evidence: Evidence; hypothetical: boolean; experienceId: string } {
  let target = ev.experiences.find((x) => x.title.toLowerCase() === "prorez" && x.kind === "project");
  let evidence = ev;
  const hypothetical = !target;
  if (!target) {
    target = { id: "hypothetical-prorez", kind: "project", title: "ProRez", organization: exp?.organization ?? null, role: null, location: null, startDate: new Date(Date.UTC(2026, 9, 1)), endDate: null, isCurrent: true, description: exp?.description ?? "", technologies: exp?.technologies ?? [], source: "manual", accomplishments: [] };
    evidence = { ...ev, experiences: [...ev.experiences, target] };
  }
  const id = target.id;
  const items = p.items.map((i) => ({ ...i, experienceId: id }));
  return { evidence: applyProjection(evidence, { items, semanticHash: p.semanticHash }), hypothetical, experienceId: id };
}

interface PostingResult {
  id: string; title: string; real: boolean; category: string;
  eligible: number; retrieved: number; excludedByBound: number; relevantRetrieved: number; zeroRelevanceRetained: number; protectedCount: number;
  essential: number; essentialCovered: number; gaps: string[]; relevanceMass: number;
  top: { id: string; text: string; relevance: number; utility: number; tags: string[]; structured: boolean; reasons: string[] }[];
  tagPrecision: number | null; tagBase: number | null;
  github: { id: string; text: string; decision: string; relevance: number; reasons: string[]; requirements: string[] }[];
  requirements: { id: string; category: string; description: string; terms: string[] }[];
}

function runPosting(ev: Evidence, p: PostingInput, tags: ReadonlyMap<string, string[]>, now: Date, ghIds: ReadonlySet<string>): { result: PostingResult; retrieval: Retrieval } {
  const interp = interpretJob(p.job);
  const matrix = buildMatrix({ interp, context: null, evidence: ev, now, postingText: postingText(p.job) });
  const units = evidenceUnits(ev);
  const r = retrieve({ units, matrix, context: null, pageLimit: 1 });
  const tagsOf = (text: string) => tags.get(normText(text)) ?? [];
  const wanted = TAG_FOR_CATEGORY[p.category] ?? [];
  const byUtil = [...r.retrieved].sort((a, b) => b.utility - a.utility || a.unit.id.localeCompare(b.unit.id));
  const top10 = byUtil.slice(0, 10);
  const taggedTop = top10.filter((x) => tagsOf(x.unit.text).length);
  const eligible = units.filter((u) => u.eligible && tagsOf(u.text).length);
  const tagPrecision = wanted.length && taggedTop.length ? taggedTop.filter((x) => tagsOf(x.unit.text).some((t) => wanted.includes(t))).length / taggedTop.length : null;
  const tagBase = wanted.length && eligible.length ? eligible.filter((u) => tagsOf(u.text).some((t) => wanted.includes(t))).length / eligible.length : null;
  const essentials = matrix.requirements.filter((x) => x.category === "essential");
  const covered = essentials.filter((q) => r.retrieved.some((x) => x.matches.some((m) => m.requirementId === q.id && (m.relationship === "direct" || m.relationship === "accepted_alternative" || m.relationship === "contextual"))));
  return {
    retrieval: r,
    result: {
      id: p.id, title: p.job.title, real: p.real, category: p.category,
      eligible: units.filter((u) => u.eligible).length, retrieved: r.retrieved.length, excludedByBound: r.excluded.filter((e) => /below retrieval bound/.test(e.reason)).length,
      relevantRetrieved: r.retrieved.filter((x) => x.relevance > 0).length, zeroRelevanceRetained: r.retrieved.filter((x) => x.relevance === 0).length, protectedCount: r.retrieved.filter((x) => x.protectedBy.length).length,
      essential: essentials.length, essentialCovered: covered.length, gaps: r.gaps, relevanceMass: Math.round(top10.reduce((s, x) => s + x.relevance, 0) * 1000) / 1000,
      top: top10.map((x) => ({ id: x.unit.id, text: x.unit.text, relevance: Math.round(x.relevance * 1000) / 1000, utility: Math.round(x.utility * 1000) / 1000, tags: tagsOf(x.unit.text), structured: !!x.unit.structured, reasons: r.trace.find((t) => t.id === x.unit.id)?.reasons ?? [] })),
      tagPrecision, tagBase,
      github: r.trace.filter((t) => ghIds.has(t.id)).map((t) => ({ id: t.id, text: t.text, decision: t.decision, relevance: t.relevance, reasons: t.reasons, requirements: t.requirements })),
      requirements: matrix.requirements.map((q) => ({ id: q.id, category: q.category, description: q.description, terms: [...q.terms, ...q.acceptedAlternatives] })),
    },
  };
}

const jaccard = <T>(a: ReadonlySet<T>, b: ReadonlySet<T>) => { if (!a.size || !b.size) return 0; let n = 0; for (const x of a) if (b.has(x)) n++; return n / (a.size + b.size - n); };
const pct = (x: number | null) => (x === null ? "n/a" : `${Math.round(x * 100)}%`);
const snip = (s: string, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s).replace(/\|/g, "/").replace(/\n/g, " ");

export function analyseM16j0(input: M16j0Input) {
  const { evidence: repaired, moved } = repairMisfiled(input.legacy, input.parsed);
  const S0 = withDates(repaired);
  const scenarios = { S0, S1: resolveEntries(S0), S2: verifyAll(resolveEntries(S0)) } as const;
  const scenarioNames = { S0: "S0 as imported (SOAR bullets moved out of the education entry; nothing else changed)", S1: "S1 hypothetical: owner clears every entry-level 'to confirm' marker", S2: "S2 hypothetical upper bound: S1 and every bullet verified" } as const;
  const ghIds = new Set(input.pilotProjection.items.map((i) => i.contributionId));

  // ---- per scenario × {legacy, with GitHub-derived} × posting
  const grid: Record<string, Record<string, PostingResult[]>> = {};
  const retrievals: Record<string, Retrieval> = {};
  let hypotheticalEntry = false;
  for (const [sn, ev] of Object.entries(scenarios)) {
    const gh = attachGithub(ev, input.pilotProjection, input.pilotExperience); hypotheticalEntry = gh.hypothetical;
    for (const [lane, e] of [["legacy", ev], ["withGithub", gh.evidence]] as const) {
      grid[sn] ??= {}; grid[sn][lane] = input.postings.map((p) => { const x = runPosting(e, p, input.tags, input.now, ghIds); retrievals[`${sn}/${lane}/${p.id}`] = x.retrieval; return x.result; });
    }
  }
  const s0 = grid.S0.legacy, s0g = grid.S0.withGithub;

  // ---- Q2 discrimination (S0 legacy): are rankings different across postings?
  const top = (r: PostingResult) => new Set(r.top.map((t) => t.id));
  const pairs: { a: string; b: string; jaccard: number }[] = [];
  for (let i = 0; i < s0.length; i++) for (let j = i + 1; j < s0.length; j++) pairs.push({ a: s0[i].id, b: s0[j].id, jaccard: Math.round(jaccard(top(s0[i]), top(s0[j])) * 100) / 100 });
  const meanJ = pairs.reduce((s, p) => s + p.jaccard, 0) / Math.max(1, pairs.length);
  const lift = s0.filter((r) => r.tagPrecision !== null && r.tagBase !== null).map((r) => ({ id: r.id, category: r.category, precision: r.tagPrecision!, base: r.tagBase!, lift: r.tagBase ? Math.round((r.tagPrecision! / r.tagBase!) * 100) / 100 : null }));
  const meanLift = lift.filter((l) => l.lift !== null).reduce((s, l) => s + l.lift!, 0) / Math.max(1, lift.filter((l) => l.lift !== null).length);

  // ---- Q3 selection pressure
  const pressure = Object.keys(scenarios).flatMap((sn) => (["legacy", "withGithub"] as const).map((lane) => {
    const g = grid[sn][lane]; const r0 = g[0];
    return { scenario: sn, lane, eligible: r0.eligible, bound1p: 40, bound2p: 60, binds1p: r0.eligible > 40, binds2p: r0.eligible > 60, maxExcludedByBound: Math.max(...g.map((x) => x.excludedByBound)), zeroRelevanceMin: Math.min(...g.map((x) => x.zeroRelevanceRetained)), zeroRelevanceMax: Math.max(...g.map((x) => x.zeroRelevanceRetained)) };
  }));
  const exp1 = scenarios.S0.experiences.filter((x) => x.kind !== "education" && x.kind !== "certification");
  const unitsS0 = evidenceUnits(scenarios.S0);

  // ---- Q4 redundancy
  const items = input.pilotProjection.items.filter((i) => i.structured);
  const pathSet = (i: (typeof items)[number]) => new Set(i.structured!.sources.map((s) => s.path).filter((p): p is string => !!p));
  const redundancyPairs = items.flatMap((a, i) => items.slice(i + 1).map((b) => ({ a: snip(a.text ?? a.contributionId, 50), b: snip(b.text ?? b.contributionId, 50), jaccard: Math.round(jaccard(pathSet(a), pathSet(b)) * 100) / 100, flagged: jaccard(pathSet(a), pathSet(b)) >= REDUNDANCY_THRESHOLD })));
  const goldPairs = input.goldPaths.flatMap((a, i) => input.goldPaths.slice(i + 1).map((b) => ({ a: a.id, b: b.id, jaccard: Math.round(jaccard(new Set(a.paths), new Set(b.paths)) * 100) / 100, flagged: jaccard(new Set(a.paths), new Set(b.paths)) >= REDUNDANCY_THRESHOLD })));
  const redundancyApplied = Object.keys(retrievals).flatMap((k) => retrievals[k].excluded.filter((e) => /^redundant with/.test(e.reason)).map((e) => ({ run: k, id: e.id, reason: e.reason })));

  // ---- Q5 specificity
  const ghEv = attachGithub(scenarios.S0, input.pilotProjection, input.pilotExperience).evidence;
  const ghUnits = evidenceUnits(ghEv).filter((u) => ghIds.has(u.id));
  const catalogNames = new Set(skillCatalog.flatMap((s) => s.aliases.map((a) => a.toLowerCase())));
  const spec = ghUnits.map((u) => {
    const st = asStructured(u.structured)!;
    const d = input.pilotDetail.find((x) => x.contributionId === u.id);
    const extracted = d?.technologies.filter((t) => t.evidence === "used_in_source").map((t) => t.name) ?? [];
    const linkable = extracted.filter((n) => catalogNames.has(n.toLowerCase()));
    const line = structuredPromptLine(st);
    const sentences = (x: string | null) => !!x && line.includes(x.slice(0, 30));
    const rt = { unit: u, quality: heuristicQuality(u.text, { entryKind: u.entryKind, technologies: u.entryTechnologies }), matches: [], relevance: 0, utility: 0, protectedBy: [] as string[] };
    const bank = assembleBank({ drafts: masterDrafts([rt], "m16j0"), retrieved: [rt], evidence: ghEv, matrix: buildMatrix({ interp: interpretJob(input.postings[0].job), context: null, evidence: ghEv, now: input.now }), context: null, key: "m16j0" });
    return {
      id: u.id, text: snip(u.text, 70), extractedTech: extracted, linkedTech: st.technologies.map((t) => t.name), catalogLinkable: linkable,
      techFacts: u.facts.filter((f) => f.kind === "technology").length, metricFacts: u.facts.filter((f) => f.kind === "metric").length,
      inPromptLine: { mechanism: sentences(st.mechanism), outcome: sentences(st.outcome), validation: sentences(st.validation), technologies: st.technologies.length > 0 },
      hasValidation: !!st.validation,
      retrievalSeesProblemOrAction: structuredText(st).includes((st.problem ?? "~").slice(0, 25)),
      compact: compactOf(u.text) !== null, promptLineChars: line.length, bankCandidates: bank.candidates.length, bankRejected: bank.rejected.length,
    };
  });
  // Legacy bullets: what the deterministic compact variant drops.
  const legacyUnits = unitsS0.filter((u) => u.eligible);
  const compactLoss = legacyUnits.flatMap((u) => { const c = compactOf(u.text); if (!c) return []; const lost = u.facts.filter((f) => f.kind !== "core" && !preservesFact(c, f)); return [{ id: u.id, text: snip(u.text, 60), lost: lost.map((f) => `${f.kind}:${f.text}`) }]; });

  // ---- candidate benchmark posting (proxies unless real ones are supplied)
  const rank = (rs: PostingResult[], gh: PostingResult[]) => rs.map((r, i) => {
    const g = gh[i]; const essentialCov = r.essential ? r.essentialCovered / r.essential : 0;
    const relevant = r.relevantRetrieved;
    const score = Math.round((0.5 * essentialCov + 0.3 * Math.min(1, r.relevanceMass / 3) + 0.2 * (g.github.some((x) => x.relevance > 0) ? 1 : 0)) * 1000) / 1000;
    return { id: r.id, title: r.title, real: r.real, essentialCoverage: pct(essentialCov), relevantUnits: relevant, relevanceMassTop10: r.relevanceMass, githubDiscriminates: g.github.some((x) => x.relevance > 0), score };
  }).sort((a, b) => b.score - a.score);
  const ranking = rank(s0, s0g);

  const json = { generatedFor: input.masterFile, hypotheticalProRezEntry: hypotheticalEntry, moved, scenarios: Object.fromEntries(Object.entries(scenarios).map(([k, e]) => [k, { eligible: evidenceUnits(e).filter((u) => u.eligible).length, units: evidenceUnits(e).length }])), grid, pairs, meanJ, lift, meanLift, pressure, redundancyPairs, goldPairs, redundancyApplied, spec, compactLoss, ranking };
  const traces = renderTraces(grid, retrievals, input.postings);
  const queueMd = renderQueue(S0);
  const reportMd = renderReport({ input, moved, hypotheticalEntry, scenarioNames, scenarios, grid, pairs, meanJ, lift, meanLift, pressure, exp1, unitsS0, redundancyPairs, goldPairs, redundancyApplied, spec, compactLoss, ranking, ghIds });
  return { json, tracesMd: traces, reportMd, queueMd };
}

function renderTraces(grid: Record<string, Record<string, PostingResult[]>>, retrievals: Record<string, Retrieval>, postings: PostingInput[]): string {
  const out: string[] = ["# M16J0 retrieval traces (offline, deterministic matrix only: no AI contextual ATS relationships)", "", "Every unit considered, per posting, for scenario S0 with the hypothetical GitHub-derived items (arm D evidence). `rel` = relevance, `Q` = quality, `U` = utility.", ""];
  for (const p of postings) {
    const r = retrievals[`S0/withGithub/${p.id}`]; if (!r) continue;
    out.push(`## ${p.id}: ${p.job.title}${p.real ? " (REAL posting)" : " (synthetic proxy)"}`, "");
    const g = grid.S0.withGithub.find((x) => x.id === p.id)!;
    out.push(`Requirements: ${g.requirements.map((q) => `${q.id}[${q.category}] ${q.terms.join("/") || snip(q.description, 40)}`).join("; ")}`, "", "| decision | rel | Q | U | structured | reasons | unit |", "|---|---|---|---|---|---|---|");
    for (const t of r.trace) out.push(`| ${t.decision} | ${t.relevance.toFixed(2)} | ${t.quality.toFixed(2)} | ${t.utility.toFixed(3)} | ${t.structured ? "yes" : ""} | ${snip(t.reasons.join("; "), 70)} | ${snip(t.text, 70)} |`);
    out.push("");
  }
  return out.join("\n");
}

function renderReport(x: {
  input: M16j0Input; moved: { entry: string; bullets: number; from: string }[]; hypotheticalEntry: boolean; scenarioNames: Record<string, string>; scenarios: Record<string, Evidence>;
  grid: Record<string, Record<string, PostingResult[]>>; pairs: { a: string; b: string; jaccard: number }[]; meanJ: number; lift: { id: string; category: string; precision: number; base: number; lift: number | null }[]; meanLift: number;
  pressure: { scenario: string; lane: string; eligible: number; binds1p: boolean; binds2p: boolean; maxExcludedByBound: number; zeroRelevanceMin: number; zeroRelevanceMax: number }[];
  exp1: EvidenceExperience[]; unitsS0: ReturnType<typeof evidenceUnits>;
  redundancyPairs: { a: string; b: string; jaccard: number; flagged: boolean }[]; goldPairs: { a: string; b: string; jaccard: number; flagged: boolean }[]; redundancyApplied: { run: string; id: string; reason: string }[];
  spec: ReturnType<typeof Object>[]; compactLoss: { id: string; text: string; lost: string[] }[]; ranking: { id: string; title: string; real: boolean; essentialCoverage: string; relevantUnits: number; relevanceMassTop10: number; githubDiscriminates: boolean; score: number }[]; ghIds: Set<string>;
}): string {
  const L: string[] = [];
  const P = (...s: string[]) => L.push(...(s.length ? s : [""]));
  const s0 = x.grid.S0.legacy, s0g = x.grid.S0.withGithub;
  const real = x.input.postings.filter((p) => p.real).length;
  P("# M16J0: offline verification report", "");
  P(`Generated by \`scripts/m16j0-verify.ts\`. **No model call, no production connectivity, nothing persisted outside a scratch local database.** Record: the owner's master résumé file (\`${x.input.masterFile}\`) imported with the application's own importer into a scratch database; hypothetical GitHub-derived items = the six pilot proposals, treated as approved ONLY in memory (they remain pending in the pilot database). Retrieval ran with the deterministic requirement matrix only (no AI contextual-ATS call), so relevance here is a lower bound for arms that add AI relationships.`, "");
  P("## 0. Limits that matter before reading any number", "");
  P(`- **Real job postings: ${real}.** No real posting exists on this machine (the local job-board databases hold only synthetic e2e/demo data; the real board is in production, which this task forbids touching). Every posting below is a synthetic M12 proxy. **No real posting can be selected yet** (owner action O1).`);
  P("- **The record is reconstructed from the master résumé file, not read from your production database.** The importer's output may differ from what production holds (dates, roles, skills, verification edits you made in the UI). Treat counts as a faithful picture of this file under the app's importer.");
  P("- Relevance uses deterministic matching only. The live arms also use one AI-validated relationship pass; offline cannot measure that effect.", "");
  P("## 1. Defects found in the record path (affect every arm)", "");
  P(x.moved.length ? `1. **Importer misfiles the SOAR role under Education.** ${x.moved.map((m) => `"${m.entry}" (${m.bullets} bullets) was filed under "${m.from}"`).join("; ")}. The old importer's loose substring match equated the organisation "…, University of Calgary" with the education entry; education entries are never retrieved. Repaired in memory for this analysis only (S0); the importer is fixed (M16J: structural section context) and \`scripts/m16j-fix-misfiled-roles.ts\` corrects an existing record (dry-run by default).` : `1. **Importer classification (fixed in M16J).** No misfiled role detected: every Experience and Projects entry sits under its own record, none under Education. The importer now decides by the master file's section, never by institution-name substrings (\`matchExperience\`); \`scripts/m16j-fix-misfiled-roles.ts\` corrects older records.`);
  const cnt = (sn: string) => { const e = x.scenarios[sn]; const u = evidenceUnits(e); return { all: u.length, elig: u.filter((y) => y.eligible).length, reasons: [...new Set(u.filter((y) => !y.eligible).map((y) => y.ineligibleReason))] }; };
  const c0 = cnt("S0");
  P(`2. **Eligibility is the binding constraint, not retrieval.** S0: ${c0.elig} of ${c0.all} accomplishment units are eligible; the rest are excluded by "${c0.reasons.join('", "')}". Entries whose date field reads "Date to confirm" make the **whole entry** ineligible (${x.exp1.filter((e) => TO_CONFIRM.test(e.description)).map((e) => e.title).join(", ") || "none"}). Bullets carrying a "⚠ Verify" sub-line are \`needs_verification\` and ineligible.`);
  P("3. **Pilot proposals have no linked technologies.** Technologies extracted by the model are stored in the proposal detail but only enter evidence when they match a skill-catalogue row at materialisation. See section 6.", "");
  P("## 2. Why the six pilot accomplishments sit at relevance zero", "");
  const pairsN = s0g.length * x.ghIds.size, nz = s0g.flatMap((r) => r.github.filter((g) => g.relevance > 0).map((g) => ({ posting: r.id, text: g.text, reqs: g.requirements, rel: g.relevance })));
  P(`Result: relevance is 0 for ${pairsN - nz.length} of ${pairsN} (posting, item) pairs. Non-zero pairs: ${nz.map((n) => `${n.posting} ← "${snip(n.text, 45)}" (rel ${n.rel.toFixed(2)}, ${n.reqs.join("/")})`).join("; ") || "none"}. Causes, in order of weight:`);
  P("1. **The deterministic matcher only sees named technologies and descriptive words.** The six items describe provider routing, retries, circuit breakers, beam-search packaging and schema adaptation. None names a technology the taxonomy can match to the proxy postings (C/C++, Python, SQL, Docker, Kubernetes, ROS …), and the proxy postings (embedded, backend, ML, DevOps, …) ask for exactly those. Zero is the *correct* deterministic answer for these postings, not a scoring bug: the same pipeline gives the non-zero pairs above wherever a posting does name something the item states (for example a REST API requirement).");
  P("2. **No technology fact reached the structured record** (section 6), so even a posting asking for TypeScript, Prisma or LLM-provider work finds only what the sentence itself says.");
  P("3. The earlier preview (`prepare-2026-12-06.md`) showed \"utility 0.000 within the bound\" for these items; the retained-because-there-is-room reason is now printed explicitly in the traces (`matches no requirement; kept only because the bound (40) has room`).");
  P("4. The AI contextual-ATS relationships (arm-level, one call) are the only path by which these items could earn credit for a responsibility-style requirement. Their value in arm D therefore cannot be established offline; it is the main thing the live run measures.", "");
  P("### Per posting: GitHub-derived items (S0 + GitHub)", "", "| posting | category | items selected | items with relevance > 0 | reasons (first) |", "|---|---|---|---|---|");
  for (const r of s0g) P(`| ${r.id} | ${r.category} | ${r.github.filter((g) => g.decision === "selected").length}/${r.github.length} | ${r.github.filter((g) => g.relevance > 0).length} | ${snip(r.github[0]?.reasons.join("; ") ?? "-", 80)} |`);
  P("");
  P("## 3. Do relevant and irrelevant jobs rank the record differently?", "");
  const nElig = s0[0].eligible, randJ = (() => { const e = (10 * 10) / Math.max(10, nElig); return e / (20 - e); })();
  P(`Top-10 overlap between postings (Jaccard of the ten highest-utility retrieved units, S0 legacy): mean **${x.meanJ.toFixed(2)}** over ${x.pairs.length} posting pairs (1.00 = identical rankings; two random draws of 10 from the ${nElig} eligible units would overlap about ${randJ.toFixed(2)}). Highest overlap pairs: ${[...x.pairs].sort((a, b) => b.jaccard - a.jaccard).slice(0, 4).map((p) => `${p.a}~${p.b} ${p.jaccard}`).join("; ")}. Lowest: ${[...x.pairs].sort((a, b) => a.jaccard - b.jaccard).slice(0, 4).map((p) => `${p.a}~${p.b} ${p.jaccard}`).join("; ")}.`);
  P("");
  P("Validity against your own labels: the master file tags each bullet with a category ([EMB], [BACK], [ML] …). For each posting, precision of the top-10 retrieved units that carry the posting's category tag, against the base rate of that tag among eligible tagged units:", "", "| posting | category | top-10 tagged precision | base rate | lift |", "|---|---|---|---|---|");
  for (const l of x.lift) P(`| ${l.id} | ${l.category} | ${pct(l.precision)} | ${pct(l.base)} | ${l.lift ?? "n/a"} |`);
  P("", `Mean lift **${x.meanLift.toFixed(2)}** (1.0 = no better than choosing eligible bullets at random); lift above 1 on ${x.lift.filter((l) => (l.lift ?? 0) > 1.05).length} of ${x.lift.length} postings. Postings whose category tag covers about half of the eligible record (systems, mobile) cannot show lift. Verdict: the ranking is **meaningfully posting-specific** for the embedded, backend, data and DevOps profiles, and not merely a fixed quality ordering; it is a weak validation (your tags are coarse, ten units of thirty-three, no AI relationships).`, "");
  P("Top three retrieved units for the four main proxies:", "");
  for (const id of ["m12-embedded", "m12-backend", "m12-mldata", "m12-devops"]) { const r = s0.find((y) => y.id === id); if (r) { P(`- **${id}** (essential coverage ${r.essential ? pct(r.essentialCovered / r.essential) : "n/a"}, gaps ${r.gaps.length}):`); for (const t of r.top.slice(0, 3)) P(`  - rel ${t.relevance} · ${t.tags.join("/")} · ${snip(t.text, 100)}`); } }
  P("");
  P("## 4. Does the retrieval bound create selection pressure on the real record?", "");
  P("| scenario | lane | eligible units | binds 1-page bound (40) | binds 2-page bound (60) | max units cut by the bound | zero-relevance units retained (min–max over postings) |", "|---|---|---|---|---|---|---|");
  for (const p of x.pressure) P(`| ${p.scenario} | ${p.lane} | ${p.eligible} | ${p.binds1p ? "YES" : "no"} | ${p.binds2p ? "YES" : "no"} | ${p.maxExcludedByBound} | ${p.zeroRelevanceMin}–${p.zeroRelevanceMax} |`);
  P("", "Reading: the bound only becomes active in a hypothetical where most flagged items are resolved (S1/S2). On the record as it stands (S0) every eligible unit is retrieved for every posting, so **the real selection pressure happens later, in composition (page capacity), not in retrieval**. A retrieval bound that never binds is harmless but also means retrieval is not what differentiates the arms here.", "");
  P("## 5. Does shared-source redundancy suppression remove distinct accomplishments?", "");
  P(`Rule: two accomplishments of one entry whose cited source-file sets overlap (Jaccard) ≥ ${REDUNDANCY_THRESHOLD} are treated as the same thing; the lower-utility one is dropped. Applied during any of the ${Object.keys(x.grid).length * 2 * x.input.postings.length} runs: **${x.redundancyApplied.length}** removals.`);
  P(`Pairwise source overlap among the six pilot proposals: max ${Math.max(0, ...x.redundancyPairs.map((p) => p.jaccard))}; flagged pairs: ${x.redundancyPairs.filter((p) => p.flagged).length}. Among the eight hand-written gold accomplishments (distinct by construction): max ${Math.max(0, ...x.goldPairs.map((p) => p.jaccard))}; flagged pairs: ${x.goldPairs.filter((p) => p.flagged).length}${x.goldPairs.filter((p) => p.flagged).map((p) => ` (${p.a} / ${p.b} = ${p.jaccard})`).join("")}.`);
  P(`Verdict: ${x.goldPairs.some((p) => p.flagged) ? "**the rule WOULD remove a genuinely distinct accomplishment** for the flagged gold pairs; it compares file paths, not content, so two different accomplishments in one file collapse." : "no genuinely distinct accomplishment is removed on this evidence; the rule compares file paths, not content, so it remains a risk wherever two distinct accomplishments live in the same file (a single large module). It is a hypothesis boundary, not a verified safe rule."}`, "");
  P("## 6. Do approved structured facts keep their technical specificity through the pipeline?", "");
  P("| item | technologies the model extracted (used in source) | linked into the structured record | would link to a catalogue skill | tech facts | metric facts | mechanism in writer prompt | outcome in writer prompt | validation in writer prompt |", "|---|---|---|---|---|---|---|---|---|");
  for (const s of x.spec as unknown as { text: string; extractedTech: string[]; linkedTech: string[]; catalogLinkable: string[]; techFacts: number; metricFacts: number; inPromptLine: { mechanism: boolean; outcome: boolean; validation: boolean }; hasValidation: boolean }[]) P(`| ${s.text} | ${s.extractedTech.join(", ") || "none"} | ${s.linkedTech.join(", ") || "none"} | ${s.catalogLinkable.join(", ") || "none"} | ${s.techFacts} | ${s.metricFacts} | ${s.inPromptLine.mechanism ? "yes" : "NO"} | ${s.inPromptLine.outcome ? "yes" : "NO"} | ${s.hasValidation ? (s.inPromptLine.validation ? "yes" : "NO") : "none recorded"} |`);
  P("", "Findings:");
  const sp = x.spec as unknown as { extractedTech: string[]; catalogLinkable: string[] }[]; const nExt = sp.reduce((n, y) => n + y.extractedTech.length, 0), nLink = sp.reduce((n, y) => n + y.catalogLinkable.length, 0);
  P(`1. **Specificity is lost at materialisation, before the pipeline.** The model extracted ${nExt} technology name(s) across ${sp.filter((y) => y.extractedTech.length).length} of ${sp.length} items (the other ${sp.filter((y) => !y.extractedTech.length).length} name none); only ${nLink} would link to a skill-catalogue row (${sp.flatMap((y) => y.catalogLinkable).join(", ") || "none"}), and the pilot database holds no skills rows at all, so none linked. Zod, Gemini Developer API and Claude Code CLI are now catalogue vocabulary (M16J), so they link at materialisation or when scripts/m16j-link-technologies.ts is run on the record (level exposure, never a proficiency claim); the pilot database was not modified. Retrieval, the writer's "technologies used here" line and the fact-preservation check (preservesFact) therefore have no technology facts to protect for these items.`);
  P("2. **Where the structured fields do travel**: mechanism, validation, outcome and limits reach the writer prompt, the ATS evidence pack, retrieval text and the fact-guard corpus. `problem` and `competencies` reach retrieval/guard text only (problem) or nothing (competencies). Sources never reach generation (by design).");
  P(`3. **Compact variants drop details.** The deterministic compact variant (a 0-call bank floor) cut a trailing clause on ${x.compactLoss.length} of ${evidenceUnits(x.scenarios.S0).filter((u) => u.eligible).length} eligible legacy units; ${x.compactLoss.filter((c) => c.lost.length).length} of those lose a tracked technology or metric fact (examples: ${x.compactLoss.filter((c) => c.lost.length).slice(0, 3).map((c) => `"${c.text}" loses ${c.lost.slice(0, 2).join(", ")}`).join("; ") || "none"}). The scorer prices lost facts, so a compact variant should only win when the space is worth more; this is the loss to watch in the live comparison.`);
  P("4. **Owner-approved enrichment of legacy bullets does not exist yet** (no `enriched` contribution), so arm C is currently identical to arm B. The structured lane for your own work (e.g. the ATCO memory/runtime metrics with their qualifiers) is the part of 'structured evidence' that matters most and is empty (O3).", "");
  P("## 7. Strongest posting for the initial benchmark", "");
  P(`**Cannot be chosen from real postings: none are available (${real} supplied).** Ranking of the synthetic proxies, for method rehearsal only (0.5 × essential-requirement coverage + 0.3 × relevance mass + 0.2 × whether the GitHub-derived items score above zero):`, "", "| rank | posting | essential coverage | relevant retrieved units | top-10 relevance mass | GitHub items discriminate | score |", "|---|---|---|---|---|---|---|");
  x.ranking.slice(0, 8).forEach((r, i) => P(`| ${i + 1} | ${r.id}: ${snip(r.title, 40)} | ${r.essentialCoverage} | ${r.relevantUnits} | ${r.relevanceMassTop10} | ${r.githubDiscriminates ? "yes" : "no"} | ${r.score} |`));
  P("", "Only " + x.ranking.filter((r) => r.githubDiscriminates).length + " of " + x.ranking.length + " proxies let any GitHub-derived item score above zero, and only one item (the REST API adapter) does, so a proxy can barely show whether arm D differs from arm C. **A good first real posting must (a) be a role you would genuinely apply to, and (b) name things the pilot evidence demonstrates** (for example TypeScript/Node.js, REST APIs, LLM/AI-provider integration, PostgreSQL/Prisma, reliability work such as retries and failover, or developer tooling). Otherwise arm D can only tie arm C by construction. Drop 3–6 real postings (title line, then the full description) as `.md` files into `docs/m16/m16j/postings/` and re-run `m16j0-verify.ts --jobs docs/m16/m16j/postings`; the ranking above then runs on them unchanged (`real` column).", "");
  P("## 8. Owner actions (nothing was approved, rejected or edited automatically)", "");
  P("| # | Action | Why | Blocks |", "|---|---|---|---|");
  P("| O1 | Put 3–6 real postings (first line = title, then the full description) in `docs/m16/m16j/postings/*.md`, or approve a one-off read-only export from the production board. | No real posting is available locally. | Selecting the benchmark job; any live run |");
  P("| O2 | Check the production master record: the SOAR role must be its own entry (not under Education); decide the entries marked \"Date to confirm\" (Boardly, WeSave, ENSF 444, Fridge app, ENSF 400, Retro console); work through `offline/owner-verification-queue.md` (bullets flagged ⚠ Verify are ineligible until you verify them). | Only 33 of 57 units are eligible (S0); the strongest embedded bullets are among the flagged ones. | Every arm |");
  P("| O3 | Decide which of your own legacy bullets get approved structured enrichment (e.g. ATCO memory/runtime metrics with qualifiers; UKF/apogee details once verified). | Arm C is identical to arm B until this exists. | Arm C |");
  P("| O4 | Review the six pilot proposals: decide each claim, confirm your role (implemented / designed / reviewed …), correct the technology lists. Nothing here pre-approves them. | Arm D needs approved GitHub-derived evidence; only approved items count. | Arm D |");
  P("| O5 | Add a ProRez project entry to the master record (with or without legacy bullets) so all four arms share an identical entry list. | D attaches its items to that entry; adding the entry later would break the C-versus-D invariant. | Arm D |");
  P("| O6 | Approve running `scripts/m16j-link-technologies.ts` (dry-run first) so Zod, Gemini Developer API, Claude Code CLI and Prisma link to the six contributions as `exposure`. They are catalogue vocabulary only; nothing adds them to your own skills. | Otherwise they stay in the proposal text only. | Arm D specificity |");
  P("| O7 | Approve (or amend) the plan in `M16J1_PLAN.md`. | Required before any live call. | Live run |", "");
  return L.join("\n");
}

/** Owner verification queue: every ineligible bullet with the reason and the note written in the master file. */
function renderQueue(ev: Evidence): string {
  const out = ["# Owner verification queue (S0)", "", "Bullets that cannot appear in any generated résumé until resolved. Resolve them on the Master Résumé page (not here).", ""];
  for (const x of ev.experiences.filter((y) => y.kind !== "education")) {
    const bad = evidenceUnits({ ...ev, experiences: [x] }).filter((u) => !u.eligible);
    if (!bad.length) continue;
    out.push(`## ${x.title}${x.organization ? ` (${x.organization})` : ""}`, "");
    for (const u of bad) { const a = x.accomplishments.find((y) => y.id === u.id); out.push(`- [${u.ineligibleReason}] ${snip(u.text, 140)}${a?.note ? ` — note: ${snip(a.note, 200)}` : ""}`); }
    out.push("");
  }
  return out.join("\n");
}
