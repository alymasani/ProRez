/**
 * Discovery recall benchmark (Workstream C20). Read-only: diagnoses each
 * reference opportunity against the database and prints the metrics. No
 * network, no model calls, no writes.
 *
 *   npx tsx --env-file=<env> scripts/linkedin/coverage-benchmark.ts benchmarks/discovery-coverage/inputs/reference.json [--out benchmarks/discovery-coverage/results/<date>.json]
 *
 * reference.json: [{ "employer", "title", "externalUrl", "requisitionId"?, "locationText"?, "seenAt", "postedAt"?, "available"? }]
 * Collect references from LinkedIn alerts whose external link is a verified employer ATS URL (never a LinkedIn URL).
 * Inputs and results live under benchmarks/*\/inputs|results (git-ignored).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getPrisma } from "../../lib/db/client";
import { scoreBenchmark, type BenchmarkReference, type BenchmarkRow } from "../../lib/jobs/coverage/benchmark";
import { diagnoseCoverage } from "../../lib/jobs/coverage/diagnose";

async function main() {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith("--"));
  const outIdx = args.indexOf("--out");
  if (!file) throw new Error("Give the reference JSON file.");
  const refs = JSON.parse(readFileSync(file, "utf8")) as BenchmarkReference[];
  if (!Array.isArray(refs) || refs.length > 500) throw new Error("Expected an array of at most 500 references.");
  const db = getPrisma();
  const rows: BenchmarkRow[] = [];
  for (const ref of refs) {
    if (/linkedin\.com/i.test(ref.externalUrl)) throw new Error(`Reference "${ref.title}" uses a LinkedIn URL; give the employer's application URL.`);
    const diagnosis = await diagnoseCoverage(db, { externalUrl: ref.externalUrl, title: ref.title, company: ref.employer, locationText: ref.locationText ?? null, seenAt: new Date(ref.seenAt) });
    rows.push({ ref, diagnosis });
    console.log(`${diagnosis.reason.padEnd(28)} ${ref.employer} · ${ref.title}${diagnosis.predicted ? " (predicted)" : ""}`);
  }
  const metrics = scoreBenchmark(rows);
  console.log(JSON.stringify(metrics, null, 2));
  if (outIdx >= 0 && args[outIdx + 1]) {
    const out = args[outIdx + 1];
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify({ generatedAt: new Date().toISOString(), metrics, rows: rows.map((r) => ({ ...r.ref, ...r.diagnosis })) }, null, 2));
  }
  await db.$disconnect();
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
