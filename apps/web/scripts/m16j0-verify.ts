/**
 * M16J0 OFFLINE VERIFICATION (no model call, no network, no production connectivity, no writes that persist outside the scratch database).
 *   M16J_DATABASE_URL=postgresql://prorez@127.0.0.1:5433/prorez_m16j PILOT_DATABASE_URL=postgresql://prorez@127.0.0.1:5433/prorez_pilot \
 *   node node_modules/tsx/dist/cli.mjs scripts/m16j0-verify.ts [--master <file.md>] [--jobs <dir of .txt/.md postings>]
 * The owner's master résumé file is imported with the app's own importer into a SCRATCH database (never production); the six pilot GitHub proposals are
 * read from the pilot database inside a transaction that is always rolled back (they stay pending). Writes docs/m16/m16j/offline/*.
 */
import "dotenv/config";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { analyseM16j0, masterTags, type PilotDetail, type PostingInput } from "../lib/benchmark/m16j0";
import { M12_HOLDOUT, M12_POSTINGS } from "../lib/studio/benchmark-fixtures";
import { importMasterResume, loadEvidence, parseMasterMarkdown } from "../lib/studio/master";
import { loadProfileRows } from "../lib/profile/load";
import { projectStructured } from "../lib/profile/projection";

const arg = (k: string, d = "") => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const local = (u: string, re: RegExp) => re.test(u);
const SCRATCH = process.env.M16J_DATABASE_URL ?? "";
const PILOT = process.env.PILOT_DATABASE_URL ?? "";
if (!local(SCRATCH, /@(127\.0\.0\.1|localhost):\d+\/[^/]*m16j/) || !local(PILOT, /@(127\.0\.0\.1|localhost):\d+\/[^/]*pilot/)) { console.error("REFUSED: scratch and pilot databases must be local (…/prorez_m16j, …/prorez_pilot)."); process.exit(3); }
const OWNER = "00000000-0000-0000-0000-000000000001";
const MASTER = arg("--master", "C:/Users/amrm2/Downloads/master_resume.md");
class Rollback extends Error { constructor(readonly payload: Awaited<ReturnType<typeof loadProfileRows>>) { super("rollback"); } }

async function main() {
  process.env.PROREZ_INTEL_EVIDENCE = "legacy";
  const scratch = new PrismaClient({ adapter: new PrismaPg({ connectionString: SCRATCH }) });
  await scratch.appUser.upsert({ where: { id: OWNER }, create: { id: OWNER, authSubject: "m16j-scratch-owner", role: "owner" }, update: {} });
  if (!(await scratch.masterResume.findUnique({ where: { userId: OWNER } }))) {
    const parsed = parseMasterMarkdown(readFileSync(MASTER, "utf8"));
    const s = await importMasterResume(scratch, OWNER, parsed);
    console.log("imported", JSON.stringify(s));
  }
  const md = readFileSync(MASTER, "utf8");
  const legacy = await loadEvidence(scratch, OWNER);

  const pilot = new PrismaClient({ adapter: new PrismaPg({ connectionString: PILOT }) });
  const pendingBefore = await pilot.contribution.count({ where: { userId: OWNER, origin: "ai_extracted", state: "needs_review" } });
  const projExp = await pilot.experience.findFirst({ where: { userId: OWNER, title: "ProRez" } });
  let rows: Awaited<ReturnType<typeof loadProfileRows>> | null = null;
  let detail: PilotDetail[] = [];
  try {
    await pilot.$transaction(async (tx) => {
      await tx.contribution.updateMany({ where: { userId: OWNER, origin: "ai_extracted" }, data: { state: "approved", ownership: "owner_confirmed", involvement: "implemented", disclosure: "public" } });
      await tx.evidenceClaim.updateMany({ where: { userId: OWNER }, data: { verification: "approved", verifiedBy: "owner" } });
      throw new Rollback(await loadProfileRows(tx as unknown as PrismaClient, OWNER));
    });
  } catch (e) { if (e instanceof Rollback) rows = e.payload; else throw e; }
  detail = (await pilot.contribution.findMany({ where: { userId: OWNER, origin: "ai_extracted" }, select: { id: true, title: true, detail: true } })).map((c) => ({ contributionId: c.id, title: c.title, technologies: (((c.detail as { technologies?: PilotDetail["technologies"] } | null)?.technologies) ?? []) }));
  const pendingAfter = await pilot.contribution.count({ where: { userId: OWNER, origin: "ai_extracted", state: "needs_review" } });
  if (!rows || pendingAfter !== pendingBefore) throw new Error(`pilot state changed (${pendingBefore} -> ${pendingAfter})`);

  const postings: PostingInput[] = [...M12_POSTINGS, ...M12_HOLDOUT].map((p) => ({ id: p.id, job: p.job, real: false, category: p.category }));
  const jobsDir = arg("--jobs");
  if (jobsDir) for (const f of readdirSync(jobsDir).filter((x) => /\.(txt|md)$/i.test(x))) {
    const text = readFileSync(path.join(jobsDir, f), "utf8"); const [first, ...rest] = text.split(/\r?\n/);
    postings.push({ id: `real-${f.replace(/\.[^.]+$/, "")}`, real: true, category: "real", job: { id: `job-${f}`, title: first.replace(/^#\s*/, "").slice(0, 120), company: "(owner supplied)", description: rest.join("\n"), responsibilities: [], qualifications: [], postingUrl: "", hash: `h-${f}`, locations: "" } });
  }
  const gold = JSON.parse(readFileSync("docs/m16/pilot/prorez-pilot-gold-set.json", "utf8")) as { gold: { id: string; paths: string[] }[] };
  const report = analyseM16j0({ legacy, parsed: parseMasterMarkdown(md), tags: masterTags(md), pilotProjection: projectStructured(rows), pilotDetail: detail, pilotExperience: projExp ? { title: projExp.title, organization: projExp.organization, description: projExp.description, technologies: projExp.technologies } : null, goldPaths: gold.gold.map((g) => ({ id: g.id, paths: g.paths })), postings, now: new Date("2026-12-06T00:00:00Z"), masterFile: MASTER });
  mkdirSync("docs/m16/m16j/offline", { recursive: true });
  writeFileSync("docs/m16/m16j/offline/m16j0-results.json", JSON.stringify(report.json, null, 1));
  writeFileSync("docs/m16/m16j/offline/m16j0-traces.md", report.tracesMd);
  writeFileSync("docs/m16/m16j/M16J0_REPORT.md", report.reportMd);
  writeFileSync("docs/m16/m16j/offline/owner-verification-queue.md", report.queueMd);
  console.log(report.reportMd.slice(0, 5000));
  await scratch.$disconnect(); await pilot.$disconnect();
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
