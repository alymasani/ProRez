/**
 * Affirm comparison: apply the owner's enrichment to the LOCAL scratch database `prorez_affirm` (a copy of the production résumé record
 * made by `affirm-snapshot-copy.cjs`). Refuses any non-local database. Production is never connected here.
 *
 *   node node_modules/tsx/dist/cli.mjs scripts/affirm-enrich-snapshot.ts [--master <master_resume.md>]
 *
 * Idempotent: it rebuilds the enrichment from the copied record each run only if the copy is fresh (re-run the copy script first to reset).
 * Sources of every text: the owner's master résumé file, the owner's enriched ATCO/SOAR/Alternative Agency supplement (2026-12-06), the owner's
 * answers in this session, and (advisory) the GitHub commit investigation. Archived metrics and hypothetical fixes are never imported.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { parseMasterMarkdown, similarity, syncAchievements } from "../lib/studio/master";
import { reconcileLegacyContributions } from "../lib/profile/backfill";

const URL = process.env.AFFIRM_DATABASE_URL ?? "postgresql://prorez@127.0.0.1:5433/prorez_affirm";
if (!/@(127\.0\.0\.1|localhost):\d+\/prorez_affirm$/.test(URL)) { console.error("REFUSED: AFFIRM_DATABASE_URL must be the local prorez_affirm scratch database."); process.exit(3); }
const arg = (k: string, d: string) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: URL }) });
const OWNER = "00000000-0000-0000-0000-000000000001";
const log: string[] = [];
const d = (y: number, m: number, day = 1) => new Date(Date.UTC(y, m - 1, day));

interface B { text: string; ver?: "verified" | "needs_verification"; note?: string; src?: string }
interface Spec {
  involvement?: string; status?: string; problem?: string; action?: string; mechanism?: string; outcome?: string; validation?: string; limitations?: string[]; skills?: string[];
  metrics?: { name: string; unit: string; bl?: number; bh?: number; rl?: number; rh?: number; q: "exact" | "approx" | "at_least" | "at_most" | "range"; text: string; context?: string; derived?: object }[];
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Entry fields (owner answers, 2026-12-06)
// ---------------------------------------------------------------------------------------------------------------------------------------------
const ENTRY_EDITS: Record<string, { match: string; data: Record<string, unknown> }> = {
  education: { match: "BSc Software Engineering", data: { endDate: d(2028, 1, 31), description: "Co-op program, Schulich School of Engineering. Expected Jan. 2028." } },
  alternative: { match: "Data Analytics Intern", data: { description: "Data analytics engagements for Nissan South Africa and a Ford market analysis (Saudi Arabia). Alternative Agency, Dubai, Jul. to Sep. 2024.", completion: "Completed" } },
  eleet: { match: "Eleet", data: { description: "Solo project, in progress: WinUI 3 desktop app for timed LeetCode practice sessions.", teamContext: "Solo project" } },
  fridge: { match: "Fridge Scanning App", data: { startDate: d(2025, 2, 1), endDate: d(2025, 4, 30), completion: "Completed", description: "Team project, Feb. to Apr. 2025. Owner's part (owner-reported): the ingredient-scanning side, feeding detected ingredients into recipe generation, calorie calculation, frontend optimisation and other work across the app. Recipes used Gemini first and GPT-4 was settled on. Backend unit and integration tests are in the owner's commits.", teamContext: "Team project; owner built the scanning, recipe-generation and calorie-calculation side plus frontend optimisation" } },
  wesave: { match: "WeSave", data: { startDate: d(2024, 11, 1), endDate: d(2024, 11, 30), completion: "Completed", description: "Team project, Nov. 2024. Owner's part (owner-reported): forecasting and AI model integration, the bank-data (Salt Edge) integration that scans transactions and builds budgets, and much of the backend.", teamContext: "Team project; owner built much of the backend" } },
};

// ---------------------------------------------------------------------------------------------------------------------------------------------
// Bullets per entry. Text from the owner's supplement; unknown specifics are kept in `note` (never printed) and in structured limitations.
// ---------------------------------------------------------------------------------------------------------------------------------------------
const BULLETS: Record<string, { entry: string; bullets: (B & { spec?: Spec })[] }> = {
  atco: { entry: "Software Developer Intern", bullets: [
    { text: "Re-engineered Power Automate workflows, cutting memory consumption from 2–3 GB to under 600 MB and processing time from about 2 minutes to 15 seconds", ver: "verified",
      spec: { involvement: "implemented", status: "implemented", outcome: "Memory use fell from 2–3 GB to under 600 MB and processing time from about 2 minutes to 15 seconds.", skills: ["power-automate"],
        limitations: ["The cause of the resource cost and the changes that produced the improvement are not established: do not assume batching, filtering, removal of nested loops, concurrency changes or that file-transfer recursion was the cause.", "The older 4 GB to 400 MB figure is archived; do not combine it with these numbers."],
        metrics: [
          { name: "workflow processing time", unit: "seconds", bl: 120, bh: 120, rl: 15, rh: 15, q: "approx", text: "about 2 minutes to 15 seconds", derived: { runtimeReduction: "about 87.5% shorter (about 8x faster)" } },
          { name: "workflow memory use", unit: "GB", bl: 2, bh: 3, rh: 0.6, q: "at_most", text: "2–3 GB to under 600 MB", derived: { memoryReduction: "at least about 70% on the reported baseline (600 MB as the upper bound; decimal units)" } },
        ] } },
    { text: "Delivered a production Power Apps solution in 3 weeks, backed by recursive Power Automate workflows that automate team processes", ver: "verified",
      spec: { involvement: "implemented", status: "implemented", skills: ["power-apps", "power-automate"], limitations: ["Business process replaced, number of users, adoption and hours saved are unknown: claim no scale."],
        metrics: [{ name: "development-to-deployment time", unit: "weeks", rl: 3, rh: 3, q: "exact", text: "three weeks" }] } },
    { text: "Developed recursive Power Automate algorithms for a two-way file-transfer system between websites", ver: "verified", src: "owner_supplement",
      spec: { involvement: "implemented", status: "implemented", skills: ["power-automate"], limitations: ["Endpoints and the relationship to the three-week Power Apps solution are unconfirmed; make no claim of bidirectional synchronisation guarantees, conflict resolution or production usage of this specific system."] } },
    { text: "Built a lifecycle-tracking solution that reconstructs historical item states from version histories, calculating the time between state transitions and the time spent in each stage", ver: "verified", src: "owner_supplement",
      note: "Pending: algorithm, treatment of repeated states or missing versions, whether SharePoint was the only data source.",
      spec: { involvement: "implemented", status: "implemented", skills: ["power-automate"], mechanism: "Fetches historical states from version histories and refines the elapsed-time calculation rather than relying on the current item state.", limitations: ["Data-source details, handling of repeated states and missing versions are unconfirmed."] } },
    { text: "Developed Power BI dashboards tracking item histories, costs, deliverable volumes and turnaround times for team performance reporting", ver: "verified", src: "owner_supplement",
      spec: { involvement: "implemented", status: "implemented", skills: ["power-bi"] } },
    { text: "Delivered a Power BI dashboard for another team in two days", ver: "verified", src: "owner_supplement", note: "The earlier comparison ('versus 2 weeks') is withheld: its baseline (estimate or previous turnaround) is unconfirmed.",
      spec: { involvement: "implemented", status: "implemented", skills: ["power-bi"], limitations: ["Do not claim time saved against an unconfirmed baseline."], metrics: [{ name: "dashboard delivery time", unit: "days", rl: 2, rh: 2, q: "exact", text: "two days" }] } },
    { text: "Created 7–8 SharePoint sites for the team and maintained 11–12 others serving 50 to 200+ users each, managing permissions and document libraries and setting up SharePoint lists as data sources for Power Apps, Power Automate, and Power BI", ver: "verified", src: "master_file",
      spec: { involvement: "implemented", status: "implemented", skills: ["sharepoint"] } },
  ] },
  soar: { entry: "Avionics Software Engineer", bullets: [
    { text: "Developed and tuned an Unscented Kalman Filter that estimates rocket altitude, velocity, and acceleration from flight sensor data and predicts apogee before peak altitude to support recovery decisions", ver: "verified",
      note: "Pending: platform/language, update rate, estimation and apogee error, test method, operational status.",
      spec: { involvement: "implemented", status: "implemented", skills: ["kalman"], limitations: ["Language and platform, update rate, estimation and apogee error, testing method and operational status are unconfirmed: do not imply flight deployment or autonomous recovery activation."] } },
    { text: "Re-architected the embedded apogee predictor for an STM32H7 running FreeRTOS, replacing a roughly 270 KB heap-based search structure with a scenario-matching approach designed to fit the system's 64 KB RTOS heap", ver: "verified",
      note: "Pending: measured footprint, hardware status, accuracy, runtime, bench/HIL/flight validation.",
      spec: { involvement: "designed", status: "unknown", skills: ["stm32", "freertos", "embedded"], mechanism: "Scenario matching replaces a memory-intensive search structure.", limitations: ["64 KB is the configured heap budget, not a measured footprint: claim no memory reduction achieved and no flight test."] } },
    { text: "Contributed to C++ ADC and analog front-end (AFE) drivers communicating over SPI for flight sensor acquisition", spec: { involvement: "implemented", status: "implemented", skills: ["spi", "device-drivers", "cpp"], limitations: ["Parts, sample rate and personal driver scope are unconfirmed."] } },
    { text: "Led flight-sensor calibration, writing a Python program that filters collected sensor data with statistical and machine learning techniques to produce sensor calibrations", spec: { involvement: "led", status: "implemented", skills: ["python", "sensor-calibration"], limitations: ["Specific techniques, sensor types and error before/after are unconfirmed."] } },
    { text: "Calibrated thermocouple sensors for SOAR and extended the requested test work with additional validation checks", ver: "verified", src: "owner_supplement", note: "Kept separate from the flight-sensor calibration program until the relationship is confirmed.",
      spec: { involvement: "implemented", status: "implemented", skills: ["sensor-calibration"] } },
    { text: "Built a Python and Pandas data-acquisition tool on LabJack hardware that plots live sensor readings on a rolling window and archives them to Excel", spec: { involvement: "implemented", status: "implemented", skills: ["python", "pandas", "excel"], limitations: ["Channel count and sample rate are unconfirmed."] } },
    { text: "Built a locally hosted simulation pipeline in Go, Python, and Svelte on an on-premises server, letting propulsion and simulation teams replay historical flight data and run validation tests", spec: { involvement: "implemented", status: "implemented", skills: ["go", "python", "svelte"], limitations: ["Personal scope across the Go services, Python models and Svelte frontend, the validation checks and flight counts are unconfirmed."] } },
    { text: "Built a Flask backend for load-cell calibration that exchanges real-time data with the GUI through a state machine and returns calibrated readings and charts", spec: { involvement: "implemented", status: "implemented", skills: ["flask", "python"], limitations: ["States, transition conditions, data rate and calibration accuracy are unconfirmed."] } },
    { text: "Integrated real-time rocket-location and 3D-position visualization using Svelte and Three.js to present critical flight information for mission monitoring", ver: "verified",
      note: "Pending: Threlte/map libraries, exact features, update rate, whether used during a launch.",
      spec: { involvement: "implemented", status: "implemented", skills: ["svelte"], mechanism: "Svelte GUI with Three.js 3D position visualisation.", limitations: ["Threlte, map libraries, update rate and launch use are unconfirmed."] } },
    { text: "Designed and optimized an avionics data-processing and visualization pipeline for static-fire datasets on the order of one million measurement points, averaging groups of points for global-scale views and supporting a moving plot with access to the full measurement history", ver: "verified", src: "owner_supplement",
      note: "Design scale, not a measured throughput; no averaging window, sampling frequency or speedup is established.",
      spec: { involvement: "designed", status: "implemented", problem: "Loading and rendering every raw measurement at once consumes space and bottlenecks the frontend.", mechanism: "Plotting adapts to the requested view: groups of points are averaged for global-scale views, and a moving plot keeps the entire measurement history accessible.",
        limitations: ["One million points is a design-scale figure, not measured throughput or a claim about a particular test.", "No averaging window, sampling frequency, aggregation beyond averaging, or exact speedup is established."],
        metrics: [{ name: "design-scale dataset size", unit: "measurement points", rl: 1_000_000, rh: 1_000_000, q: "approx", text: "on the order of one million measurement points", context: "design scale, not measured throughput" }] } },
    { text: "Developed a metadata-class data-access mechanism that retrieves x/y measurement values on demand, loading data in chunks and unloading chunks that are no longer needed to reduce the data held by the frontend", ver: "verified", src: "owner_supplement",
      spec: { involvement: "implemented", status: "implemented", mechanism: "On-demand x/y retrieval with chunk loading and unloading based on need.", outcome: "Reduced unnecessary data held by the frontend (owner-reported; no measured figure).",
        limitations: ["No cache policy, storage format, database, network protocol or eviction algorithm is established.", "No measured memory, frame-rate or latency improvement is established."] } },
    { text: "Developed avionics data-analysis tooling with server-based file storage and retrieval, data filtering, charts and dashboards", ver: "needs_verification", src: "owner_supplement",
      note: "Overlap pending: relationship to the simulation/replay pipeline and the static-fire pipeline is unconfirmed; held out of the résumé until the owner confirms it is distinct. GitHub (UCSOAR/AvionicsPropulsionPipeline, owner commits Dec 2024 to Apr 2025: frontend connection, Svelte sidebar, calibration-row backend) is context only." },
  ] },
  aa: { entry: "Data Analytics Intern", bullets: [
    { text: "Applied unsupervised machine learning with K-means clustering in Python to segment Nissan South Africa website visitors and identify audience trends for targeted marketing", ver: "verified", spec: { involvement: "implemented", status: "implemented", skills: ["python", "scikit-learn", "data-analysis"], limitations: ["Number of segments, dataset size, features and use of the segments are unconfirmed; the conflicting 15%/25% figures are not used."] } },
    { text: "Developed dynamic Power BI dashboards using Adobe Analytics website data to communicate audience and website performance insights for Nissan South Africa", ver: "verified", spec: { involvement: "implemented", status: "implemented", skills: ["power-bi", "adobe-analytics"] } },
    { text: "Analyzed Ford's market in Saudi Arabia and proposed growth strategies based on the market analysis", ver: "verified", spec: { involvement: "implemented", status: "implemented", skills: ["data-analysis"], limitations: ["No measured marketing impact is established."] } },
  ] },
  fridge: { entry: "Fridge Scanning App", bullets: [
    { text: "Built the ingredient-scanning side of a fridge-scanning app: a Python OpenCV service that recognises ingredients, connected through the Node.js backend to GPT-4 for personalized, step-by-step recipes", ver: "verified", src: "owner_supplement",
      note: "Owner-reported scope. Recipes used Gemini first; GPT-4 was settled on. Recognition accuracy and whether OpenCV alone or GPT-4 vision does the recognition are unconfirmed.",
      spec: { involvement: "implemented", status: "implemented", skills: ["opencv", "python", "llm"], limitations: ["Recognition accuracy and the exact split between OpenCV and GPT-4 vision are unconfirmed."] } },
    { text: "Added calorie calculation to the recipe suggestions", ver: "verified", src: "owner_supplement", note: "Owner-reported. Method (prompted nutrition facts versus a nutrition table) unconfirmed.", spec: { involvement: "implemented", status: "implemented", limitations: ["Calculation method is unconfirmed."] } },
    { text: "Optimized the React Native frontend of the app", ver: "verified", src: "owner_supplement", note: "Owner-reported; what was optimised and by how much is unconfirmed.", spec: { involvement: "implemented", status: "implemented", skills: ["react-native"], limitations: ["What was optimised is unconfirmed; claim no measured improvement."] } },
    { text: "Wrote backend unit and integration tests for the app along with a documented test plan", ver: "verified", src: "github_commit", note: "From the owner's commits on 2025-03-21/22 (advisory).", spec: { involvement: "tested", status: "tested", skills: ["unit-testing"], limitations: ["Test counts and coverage are unconfirmed."] } },
  ] },
};

async function main() {
  const master = parseMasterMarkdown(readFileSync(arg("--master", "C:/Users/amrm2/Downloads/master_resume.md"), "utf8"));
  const exps = await db.experience.findMany({ where: { userId: OWNER }, include: { accomplishments: true } });
  if (!exps.length) throw new Error("scratch database is empty: run scripts/affirm-snapshot-copy.cjs first");
  const find = (m: string) => exps.find((x) => x.title === m || x.title.startsWith(m)) ?? null;

  // 1. Entry edits
  for (const [k, e] of Object.entries(ENTRY_EDITS)) {
    const x = find(e.match); if (!x) { log.push(`MISSING entry ${k}`); continue; }
    await db.experience.update({ where: { id: x.id }, data: e.data as never }); log.push(`entry ${x.title}: ${Object.keys(e.data).join(", ")}`);
  }

  // 2. Bullets: explicit owner text (updates the best-matching existing bullet, otherwise inserts)
  const specByText = new Map<string, Spec>();
  const claimed = new Set<string>();
  for (const [key, grp] of Object.entries(BULLETS)) {
    const x = find(grp.entry); if (!x) { log.push(`MISSING entry for bullets ${key}`); continue; }
    let pos = Math.max(-1, ...x.accomplishments.map((a) => a.position)) + 1;
    for (const b of grp.bullets) {
      const best = x.accomplishments.filter((a) => !claimed.has(a.id)).map((a) => ({ a, s: similarity(a.text, b.text) })).sort((p, q) => q.s - p.s)[0];
      if (best && best.s >= 0.5) {
        claimed.add(best.a.id);
        await db.resumeAccomplishment.update({ where: { id: best.a.id }, data: { text: b.text, verification: b.ver ?? best.a.verification, note: b.note ?? "", ...(b.src ? { source: b.src } : {}) } });
        log.push(`${key} UPDATE (${best.s.toFixed(2)}) ${best.a.verification}→${b.ver ?? best.a.verification}: ${b.text.slice(0, 70)}`);
      } else {
        const c = await db.resumeAccomplishment.create({ data: { userId: OWNER, experienceId: x.id, text: b.text, verification: b.ver ?? "verified", note: b.note ?? "", position: pos++, source: b.src ?? "owner_supplement" } });
        claimed.add(c.id); log.push(`${key} INSERT ${b.ver ?? "verified"}: ${b.text.slice(0, 70)}`);
      }
      if (b.spec) specByText.set(b.text, b.spec);
    }
  }

  // 3. Everything else: restore the master file's richer wording where the stored bullet is a shorter restatement (never overwrites different content)
  const fresh = await db.experience.findMany({ where: { userId: OWNER }, include: { accomplishments: true } });
  for (const pe of master.entries) {
    const x = fresh.find((e) => (pe.title.includes(e.title) || e.title.includes(pe.title) || pe.title.split(" — ")[0] === e.title || pe.title.split(" (")[0] === e.title.split(" (")[0]) && (pe.section === "education" ? e.kind === "education" : e.kind !== "education"));
    if (!x) continue;
    for (const pb of pe.bullets) {
      const m = x.accomplishments.filter((a) => !claimed.has(a.id)).map((a) => ({ a, s: similarity(a.text, pb.text) })).sort((p, q) => q.s - p.s)[0];
      if (m && m.s >= 0.6 && pb.text.length > m.a.text.length + 8) {
        claimed.add(m.a.id);
        await db.resumeAccomplishment.update({ where: { id: m.a.id }, data: { text: pb.text } }); log.push(`master-upgrade ${x.title}: ${m.a.text.length}→${pb.text.length} chars`);
      }
    }
  }
  for (const x of fresh) await syncAchievements(db, OWNER, x.id);

  // 4. Legacy-linked contributions (the existing backfill), then structured enrichment for the owner-described bullets
  const bf = await reconcileLegacyContributions(db, OWNER); log.push(`backfill ${JSON.stringify(bf)}`);
  const accs = await db.resumeAccomplishment.findMany({ where: { userId: OWNER }, include: { contribution: { include: { claims: true } } } });
  const skillIds = new Set((await db.skill.findMany({ select: { id: true } })).map((s) => s.id));
  let enriched = 0;
  for (const a of accs) {
    const spec = specByText.get(a.text); if (!spec || !a.contribution) continue;
    const c = a.contribution; const approved = a.verification === "verified";
    const detail = { problem: spec.problem ?? null, action: spec.action ?? null, mechanism: spec.mechanism ?? null, outcome: spec.outcome ?? null, validation: spec.validation ?? null, limitations: spec.limitations ?? [] };
    await db.contribution.update({ where: { id: c.id }, data: { enriched: approved, ownership: "owner_confirmed", ownershipBasis: "Owner-reported (2026-12-06 supplement and session answers)", involvement: spec.involvement ?? "unknown", implementationStatus: spec.status ?? "unknown", detail, state: approved ? "approved" : "needs_review" } });
    const claim = c.claims.find((x) => x.claimType === "action");
    if (claim) {
      await db.evidenceClaim.update({ where: { id: claim.id }, data: { limitations: spec.limitations ?? [], verification: approved ? "approved" : "needs_review", verifiedBy: approved ? "owner" : null } });
      await db.evidenceMetric.deleteMany({ where: { claimId: claim.id } });
      for (const m of spec.metrics ?? []) await db.evidenceMetric.create({ data: { userId: OWNER, claimId: claim.id, name: m.name, unit: m.unit, baselineLow: m.bl ?? null, baselineHigh: m.bh ?? null, resultLow: m.rl ?? null, resultHigh: m.rh ?? null, qualifier: m.q, originalText: m.text, context: m.context ?? null, derived: (m.derived ?? undefined) as never, attribution: "personal" } });
    }
    await db.contributionSkill.deleteMany({ where: { contributionId: c.id } });
    for (const s of spec.skills ?? []) if (skillIds.has(s)) await db.contributionSkill.create({ data: { userId: OWNER, contributionId: c.id, skillId: s, role: "tool", level: "direct" } }); else log.push(`skill not in scratch catalogue: ${s}`);
    enriched += approved ? 1 : 0;
  }
  log.push(`structured enrichment applied to ${enriched} contributions`);
  const counts = { experiences: await db.experience.count({ where: { userId: OWNER } }), accomplishments: await db.resumeAccomplishment.count({ where: { userId: OWNER } }), contributions: await db.contribution.count({ where: { userId: OWNER } }), enriched: await db.contribution.count({ where: { userId: OWNER, enriched: true } }) };
  log.push(`counts ${JSON.stringify(counts)}`);
  writeFileSync("docs/m16/m16j/private/affirm-snapshot-changes.txt", log.join("\n") + "\n");
  console.log(log.join("\n"));
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); }).finally(() => db.$disconnect());
