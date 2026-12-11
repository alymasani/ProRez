/**
 * M18 Bounded Production M16 Activation:
 * Links, indexes, and runs bounded Codex semantic extraction on the 3 authorized public repositories:
 *   1. alymasani/ParaGuardian
 *   2. UCSOAR/AvionicsPropulsionPipeline
 *   3. alymasani/ProRez
 *
 * Uses 100% existing M16 infrastructure (workflow.ts, sync.ts, prisma-store.ts, analyze.ts, store.ts).
 * Never writes to any GitHub repository; never auto-approves inferred ownership (proposals land as needs_review).
 */
import { getPrisma } from "../lib/db/client";
import { createGithubClient } from "../lib/github/client";
import { loadGithubConnections } from "../lib/github/credentials";
import { knownSecretValues } from "../lib/projects/qa";
import { claimNextSyncJob, createPrismaSyncStore } from "../lib/repo-index/prisma-store";
import { processJob, type GithubReader } from "../lib/repo-index/sync";
import { processAnalysisJob } from "../lib/repo-ai/analyze";
import { claimNextAnalysisJob, createPrismaAnalysisStore } from "../lib/repo-ai/store";
import { productionProvider } from "../lib/repo-ai/worker";
import { configureRepository, linkRepository, setProviderConsent, startAnalysis, startIndexing } from "../lib/repo-ai/workflow";

const db = getPrisma();
const OWNER_TAG = "m18-activation-cli";

const TARGETS = [
  { owner: "alymasani", name: "ParaGuardian", branch: "main", expMatch: /paraguardian/i, maxSubsystems: 4 },
  { owner: "UCSOAR", name: "AvionicsPropulsionPipeline", branch: "master", expMatch: /soar|avionics/i, maxSubsystems: 3 },
  { owner: "alymasani", name: "ProRez", branch: "main", expMatch: /prorez/i, maxSubsystems: 3 },
] as const;

async function main() {
  const mr = await db.masterResume.findFirst({ orderBy: { updatedAt: "desc" }, select: { userId: true } });
  if (!mr) throw new Error("No master_resumes row found");
  const userId = mr.userId;

  const connections = loadGithubConnections(process.env);
  const conn = connections[0];
  if (!conn) throw new Error("No PROREZ_GITHUB_*_TOKEN connection found");
  const ghClient = createGithubClient(conn, (url, init) => fetch(url, init));
  const reader = (name: string): GithubReader | null => {
    const c = connections.find((x) => x.name === name);
    return c ? (createGithubClient(c, (url, init) => fetch(url, init)) as unknown as GithubReader) : null;
  };
  const knownSecrets = () => [...knownSecretValues(process.env), ...connections.map((c) => c.token)];
  const log = (event: string, data?: Record<string, unknown>) => console.log(`[M16:${event}]`, JSON.stringify(data ?? {}));

  const experiences = await db.experience.findMany({ where: { userId }, select: { id: true, title: true, organization: true, kind: true } });
  const results: Record<string, unknown>[] = [];

  for (const t of TARGETS) {
    // 1. Fetch repo metadata from GitHub (read-only)
    const ghRes = await fetch(`https://api.github.com/repos/${t.owner}/${t.name}`, {
      headers: { Authorization: `Bearer ${conn.token}`, Accept: "application/vnd.github+json", "User-Agent": "ProRez-M16" },
    });
    if (!ghRes.ok) throw new Error(`GitHub lookup failed for ${t.owner}/${t.name}: ${ghRes.status}`);
    const ghRepo = (await ghRes.json()) as { id: number; private: boolean; fork: boolean; archived: boolean; default_branch: string; full_name: string; description: string | null; html_url: string };

    // 2. Link repository (idempotent) + match Experience
    const exp = experiences.find((e) => t.expMatch.test(`${e.title} ${e.organization ?? ""}`));
    const linked = await linkRepository(db, {
      userId,
      connection: conn.name,
      experienceId: exp?.id ?? null,
      info: {
        id: ghRepo.id,
        owner: t.owner,
        name: t.name,
        visibility: ghRepo.private ? "private" : "public",
        isFork: Boolean(ghRepo.fork),
        isArchived: Boolean(ghRepo.archived),
        defaultBranch: ghRepo.default_branch || t.branch,
      },
    });
    if (!linked.ok) throw new Error(`linkRepository failed for ${t.owner}/${t.name}: ${linked.error}`);
    const repoId = linked.id;

    // 3. Configure disclosure + grant Codex provider consent
    await configureRepository(db, userId, repoId, {
      disclosure: "allowed",
      experienceId: exp?.id ?? null,
      status: "linked",
    });
    await setProviderConsent(db, userId, repoId, "codex", true);

    // 4. Deterministic indexing via real M16 processJob()
    await startIndexing(db, userId, repoId);
    const syncJob = await claimNextSyncJob(db, OWNER_TAG, new Date());
    let syncOutcome = "already_indexed";
    if (syncJob) {
      syncOutcome = await processJob({ store: createPrismaSyncStore(db, OWNER_TAG), reader, now: () => new Date(), log, get knownSecrets() { return knownSecrets(); } }, syncJob);
    }

    const subsystems = await db.repositorySubsystem.findMany({
      where: { userId, repositoryId: repoId, state: "current" },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    });

    // Pick top engineering subsystems (skip dot-dirs, root, docs, vendor/driver dirs)
    const prioritized = subsystems
      .filter((s) => !/^(\.|(\(root\))|docs?|tests?|e2e|infra|scripts|public|assets|drivers|middlewares|cmake)/i.test(s.name))
      .slice(0, t.maxSubsystems);
    const chosen = prioritized.length ? prioritized : subsystems.slice(0, t.maxSubsystems);

    // 5. Bounded semantic extraction via real M16 processAnalysisJob() (Codex gpt-6.2-sol medium)
    let analysisOutcome = "skipped_no_subsystems";
    if (chosen.length) {
      const enq = await startAnalysis(
        db,
        userId,
        repoId,
        ["codex"],
        { maxCalls: chosen.length + 3, maxInputTokens: 160_000, maxOutputTokens: 60_000, maxCostUsd: 5 },
        chosen.map((s) => s.name),
      );
      if (enq.ok) {
        const aiJob = await claimNextAnalysisJob(db, OWNER_TAG, new Date());
        if (aiJob) {
          const aiEnv = { ...process.env, PROREZ_STUDIO_CODEX_MODEL: "gpt-6.2-sol", PROREZ_STUDIO_CODEX_EFFORT: "medium" };
          analysisOutcome = await processAnalysisJob(
            {
              store: createPrismaAnalysisStore(db, OWNER_TAG),
              reader,
              provider: (n) => productionProvider(n, aiEnv),
              now: () => new Date(),
              log,
              knownSecrets,
            },
            aiJob,
          );
        }
      } else {
        analysisOutcome = `enqueue_error:${"reason" in enq ? enq.reason : "unknown"}`;
      }
    }

    const proposals = await db.contribution.findMany({
      where: { userId, repositoryId: repoId },
      select: { id: true, title: true, state: true, ownership: true, involvement: true, implementationStatus: true, origin: true },
    });

    results.push({
      repo: `${t.owner}/${t.name}`,
      repoId,
      experienceLinked: exp?.title ?? null,
      syncOutcome,
      totalSubsystems: subsystems.length,
      analyzedSubsystems: chosen.map((s) => s.name),
      analysisOutcome,
      proposalsCount: proposals.length,
      proposals: proposals.map((p) => ({ title: p.title, state: p.state, ownership: p.ownership, involvement: p.involvement, status: p.implementationStatus })),
    });
  }

  console.log("M16_ACTIVATION_SUMMARY:", JSON.stringify(results, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
