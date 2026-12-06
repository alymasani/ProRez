/**
 * M16J PREPARATION (no model call, no network, no writes that persist). Offline diagnostic preview of the M16J arms.
 *   PILOT_DATABASE_URL=<local pilot db> node node_modules/tsx/dist/cli.mjs scripts/m16j-prepare.ts
 * Takes the 6 pending pilot proposals, treats them as approved ONLY inside a transaction that is always rolled back (verified at the end: every
 * proposal is still pending), attaches them to the benchmark candidate's project entry, and shows how M15 retrieval would treat them for each
 * fixture posting: selected or excluded, and why. This is a HYPOTHETICAL preview: nothing here is evidence until the owner approves it.
 * Writes docs/m16/m16j/prepare-<date>.md.
 */
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { evidenceUnits, retrieve } from "../lib/composition/evidence";
import { buildMatrix } from "../lib/composition/requirements";
import { interpretJob } from "../lib/intelligence/job";
import { applyProjection, projectStructured } from "../lib/profile/projection";
import { loadProfileRows } from "../lib/profile/load";
import { M12_POSTINGS, richBenchmarkEvidence } from "../lib/studio/benchmark-fixtures";

const url = process.env.PILOT_DATABASE_URL ?? "";
if (!/@(127\.0\.0\.1|localhost):\d+\/[^/]*pilot/.test(url)) { console.error("REFUSED: PILOT_DATABASE_URL must be the local pilot database."); process.exit(3); }
const OWNER = "00000000-0000-0000-0000-000000000001";
class Rollback extends Error { constructor(readonly payload: Awaited<ReturnType<typeof loadProfileRows>>) { super("rollback"); } }

async function main() {
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  const pendingBefore = await db.contribution.count({ where: { userId: OWNER, origin: "ai_extracted", state: "needs_review" } });
  let rows: Awaited<ReturnType<typeof loadProfileRows>> | null = null;
  try {
    await db.$transaction(async (tx) => {
      await tx.contribution.updateMany({ where: { userId: OWNER, origin: "ai_extracted" }, data: { state: "approved", ownership: "owner_confirmed", involvement: "implemented", disclosure: "public" } });
      await tx.evidenceClaim.updateMany({ where: { userId: OWNER }, data: { verification: "approved", verifiedBy: "owner" } });
      throw new Rollback(await loadProfileRows(tx as unknown as PrismaClient, OWNER));
    });
  } catch (e) { if (e instanceof Rollback) rows = e.payload; else throw e; }
  const pendingAfter = await db.contribution.count({ where: { userId: OWNER, origin: "ai_extracted", state: "needs_review" } });
  await db.$disconnect();
  if (!rows || pendingAfter !== pendingBefore) throw new Error(`state changed (${pendingBefore} -> ${pendingAfter} pending): investigate`);

  const base = richBenchmarkEvidence();
  const target = base.experiences.find((x) => x.kind === "project")!;
  const hypo = projectStructured({ ...rows, contributions: rows.contributions.map((c) => ({ ...c, experienceId: target.id })) });
  const withD = applyProjection(base, hypo);
  const out: string[] = [];
  const P = (s = "") => out.push(s);
  P(`# M16J preparation preview (${new Date().toISOString().slice(0, 10)}): HYPOTHETICAL, offline, no model call`);
  P(`The ${pendingAfter} pilot proposals remain **pending** (verified: ${pendingBefore} before, ${pendingAfter} after). They were treated as approved only inside a rolled-back transaction, and attached to "${target.title}" of the benchmark candidate.\n`);
  P(`Projected hypothetical items: ${hypo.items.length}. Arm D (structured + GitHub-derived) preview vs arm B/C-without-structured (legacy), M15 retrieval bound 40 (1 page).\n`);
  P("| Posting | Legacy retrieved | With structured retrieved | Hypothetical items selected | Selected-by (trace) |");
  P("|---|---|---|---|---|");
  const detail: string[] = [];
  for (const p of M12_POSTINGS) {
    const interp = interpretJob(p.job);
    const mA = buildMatrix({ interp, context: null, evidence: base, now: new Date("2026-12-06T00:00:00Z") });
    const mD = buildMatrix({ interp, context: null, evidence: withD, now: new Date("2026-12-06T00:00:00Z") });
    const a = retrieve({ units: evidenceUnits(base), matrix: mA, context: null, pageLimit: 1 });
    const d = retrieve({ units: evidenceUnits(withD), matrix: mD, context: null, pageLimit: 1 });
    const mine = d.trace.filter((t) => hypo.items.some((i) => i.contributionId === t.id));
    const sel = mine.filter((t) => t.decision === "selected");
    P(`| ${p.id} | ${a.retrieved.length} | ${d.retrieved.length} | ${sel.length}/${mine.length} | ${sel.map((t) => t.reasons[0]).join("; ").slice(0, 120) || "-"} |`);
    detail.push(`\n### ${p.id}: ${p.job.title}`);
    for (const t of mine) detail.push(`- ${t.decision.toUpperCase()} · rel ${t.relevance.toFixed(2)} · Q ${t.quality.toFixed(2)} · U ${t.utility.toFixed(3)} · reqs [${t.requirements.join(", ")}] · ${t.reasons.join("; ")} · ${t.text.slice(0, 90)}`);
  }
  out.push(...detail);
  mkdirSync("docs/m16/m16j", { recursive: true });
  const f = `docs/m16/m16j/prepare-${new Date().toISOString().slice(0, 10)}.md`;
  writeFileSync(f, out.join("\n") + "\n"); console.log(out.join("\n").slice(0, 6000)); console.log(`\nsaved ${f}`);
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
