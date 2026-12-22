/**
 * Owner-review evidence proposals (docs/m22/ATS_SCORING_AUDIT.md §6). 0 model calls.
 *
 *   tsx --env-file=.env.supabase.local scripts/evidence/github-proposals.ts [manifest]            dry run (default): prints the plan
 *   tsx --env-file=.env.supabase.local scripts/evidence/github-proposals.ts [manifest] --apply    creates needs_review contributions
 *
 * Default manifest: docs/m22/private/evidence-proposals.json (git-ignored). Applying never approves anything: each
 * proposal waits in Master Profile → Evidence, and résumé generation cannot see it until the owner approves it.
 */
import { readFileSync } from "node:fs";
import { getPrisma } from "../../lib/db/client";
import { applyProposals, manifestSchema, planProposals, proposalIssues } from "../../lib/profile/evidence-proposals";

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const file = args.find((a) => !a.startsWith("--")) ?? "docs/m22/private/evidence-proposals.json";
  const manifest = manifestSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  const issues = proposalIssues(manifest);
  if (issues.length) { for (const i of issues) console.error(`✗ ${i.key}: ${i.problem}`); process.exit(1); }
  const db = getPrisma();
  const owner = await db.masterResume.findFirst({ orderBy: { updatedAt: "desc" }, select: { userId: true } });
  if (!owner) throw new Error("No master résumé owner found.");
  const steps = apply ? (await applyProposals(db, owner.userId, manifest)).steps : await planProposals(db, owner.userId, manifest);
  const byKey = new Map(manifest.proposals.map((p) => [p.key, p]));
  for (const s of steps) {
    const p = byKey.get(s.key)!;
    const what = s.action === "create" ? (apply ? "created (needs_review)" : "would create (needs_review)") : s.action === "exists" ? `already proposed (${s.state})` : `skipped: ${s.reason}`;
    console.log(`${s.key} [${p.attribution}] ${what}\n  ${p.title}${p.questions.length ? `\n  ? ${p.questions.join("\n  ? ")}` : ""}`);
  }
  console.log(`\n${apply ? "Applied" : "Dry run"}: ${steps.filter((s) => s.action === "create").length} to create, ${steps.filter((s) => s.action === "exists").length} existing, ${steps.filter((s) => s.action === "skip").length} skipped. Nothing approved.`);
  await db.$disconnect();
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
