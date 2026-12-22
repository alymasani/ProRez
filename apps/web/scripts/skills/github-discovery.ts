/**
 * Stage 2 GitHub skill discovery (CLI). Read-only GitHub GETs, read-only database, no model calls.
 *
 * Enumerates every repository the owner owns, collaborates on, belongs to through an organization or contributed pull
 * requests to; scans each one that changed (incremental); builds the Master Skills inventory with separate discovery,
 * involvement, proficiency, confidence and eligibility; writes concise owner-confirmation proposals.
 *
 *   npx tsx --env-file=<env> scripts/skills/github-discovery.ts [--connection personal] [--max-calls 3000]
 *       [--store file|db] [--seed-from-file] [--file docs/m22/private/github-skill-scan.json] [--report docs/m22/private/GITHUB_SKILLS.md]
 *
 * --store file (default) keeps scans in a private, git-ignored JSON file and writes nothing to the database.
 * --store db needs migration 20270202000000_skill_discovery and writes only repository_skill_scans / skill_inventories.
 * Never writes to the master record: proposals wait for the owner.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getPrisma } from "../../lib/db/client";
import { createGithubClient } from "../../lib/github/client";
import { connectionByName } from "../../lib/github/credentials";
import { parseIdentities } from "../../lib/github/identity";
import type { SkillInventory } from "../../lib/skill-discovery/inventory";
import { runSkillDiscovery, DEFAULT_MAX_CALLS } from "../../lib/skill-discovery/service";
import { createFileScanStore, createPrismaScanStore } from "../../lib/skill-discovery/store";
import { loadEvidence } from "../../lib/studio/master";

const arg = (name: string, fallback: string) => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : fallback; };

function report(inv: SkillInventory, run: Record<string, unknown>): string {
  const lines = [`# GitHub skill discovery (private)`, ``, `Generated ${inv.generatedAt}. Read-only GitHub; 0 model calls. Run: \`${JSON.stringify(run)}\``, ``,
    `## Coverage`, ``, `| Repositories | Scanned | With your commits or PRs | Via your PRs elsewhere | Partial | Empty | Failed |`, `|---:|---:|---:|---:|---:|---:|---:|`,
    `| ${inv.repos.total} | ${inv.repos.scanned} | ${inv.repos.withOwnCommits} | ${inv.repos.viaPullRequests} | ${inv.repos.partial} | ${inv.repos.empty} | ${inv.repos.failed} |`, ``,
    `Skills: ${inv.summary.skills} · already in your record: ${inv.summary.eligible} (${inv.summary.recordOnly} only in the record) · **writers can't see yet: ${inv.summary.needsConfirmation}** · no personal involvement: ${inv.summary.notEligible}`, ``,
    `| Domain | Skills |`, `|---|---:|`, ...Object.entries(inv.summary.byDomain).sort((a, b) => b[1] - a[1]).map(([d, n]) => `| ${d} | ${n} |`), ``,
    `## Confirmation proposals (${inv.proposals.length})`, ``, `| Skill | Domain | Involvement | Proficiency | Confidence | Last used | Repositories | Question |`, `|---|---|---|---|---|---|---|---|`,
    ...inv.proposals.map((p) => `| ${p.name} | ${p.domain} | ${p.involvement} | ${p.proficiency} | ${p.confidence} | ${p.lastUsed?.slice(0, 10) ?? "—"} | ${p.repos.length} | ${p.question.replace(/\|/g, "/")} |`), ``,
    `## Full inventory`, ``, `| Skill | Domain | Repos | Involvement | Proficiency | Confidence | Eligibility | Last used |`, `|---|---|---:|---|---|---|---|---|`,
    ...inv.skills.map((s) => `| ${s.name} | ${s.domain} | ${s.discovery.repos} | ${s.involvement} | ${s.proficiency} | ${s.confidence} | ${s.eligibility} | ${s.lastUsed?.slice(0, 10) ?? "—"} |`)];
  return lines.join("\n") + "\n";
}

async function main() {
  const db = getPrisma();
  const owner = await db.masterResume.findFirst({ orderBy: { updatedAt: "desc" }, select: { userId: true, identities: true } });
  if (!owner) throw new Error("No master résumé found.");
  const conn = connectionByName(arg("connection", "personal"));
  if (!conn) throw new Error("GitHub connection not configured (PROREZ_GITHUB_<NAME>_TOKEN).");
  const gh = createGithubClient(conn, (url, init) => fetch(url, init));
  const evidence = await loadEvidence(db, owner.userId);
  const linked = await db.repository.findMany({ where: { userId: owner.userId, experienceId: { not: null } }, select: { owner: true, name: true, experience: { select: { id: true, title: true } } } });
  const links = Object.fromEntries(linked.filter((r) => r.experience).map((r) => [`${r.owner}/${r.name}`, { id: r.experience!.id, title: r.experience!.title }]));
  const storeKind = arg("store", "file");
  const store = storeKind === "db" ? createPrismaScanStore(db, owner.userId) : createFileScanStore(path.resolve(arg("file", "docs/m22/private/github-skill-scan.json")));
  // --seed-from-file: copy the private file store's scans into the database store once, so the scheduled worker starts
  // incremental (≈9 GitHub calls a day) instead of re-reading all repositories (≈1,450 calls).
  if (storeKind === "db" && process.argv.includes("--seed-from-file")) {
    const file = createFileScanStore(path.resolve(arg("file", "docs/m22/private/github-skill-scan.json")));
    const have = new Set((await store.meta()).map((m) => m.githubRepoId));
    const ids = (await file.meta()).map((m) => m.githubRepoId).filter((id) => !have.has(id));
    for (const scan of (await file.load(ids)).values()) await store.save(scan);
    process.stderr.write(`seeded ${ids.length} scans from the file store (${have.size} already in the database)\n`);
  }
  const t0 = Date.now();
  const r = await runSkillDiscovery({
    gh, store, identities: parseIdentities(owner.identities), evidence, links, now: () => new Date(), maxCalls: Number(arg("max-calls", String(DEFAULT_MAX_CALLS))),
    log: (e, d) => process.stderr.write(`${e} ${JSON.stringify(d)}\n`),
  });
  const run = { store: storeKind, calls: r.calls, repos: r.repos, scanned: r.scanned, reused: r.reused, deferred: r.deferred, failed: r.failed.length, stoppedBy: r.stoppedBy, seconds: Math.round((Date.now() - t0) / 1000), modelCalls: 0 };
  if (r.inventory) {
    const out = path.resolve(arg("report", "docs/m22/private/GITHUB_SKILLS.md"));
    mkdirSync(path.dirname(out), { recursive: true }); writeFileSync(out, report(r.inventory, run));
  }
  // Aggregates only on stdout (repository and skill details stay in the private report).
  console.log(JSON.stringify({ ...run, failedRepos: r.failed.map((f) => f.error), inventory: r.inventory ? { repos: r.inventory.repos, summary: r.inventory.summary, proposals: r.inventory.proposals.length } : null }, null, 2));
  await db.$disconnect();
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
