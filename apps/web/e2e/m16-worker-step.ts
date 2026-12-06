/**
 * One-step M16 worker runner for the Playwright DB e2e. Usage: tsx e2e/m16-worker-step.ts sync|analyze
 * Claims at most one job from E2E_DATABASE_URL and processes it with a FAKE GitHub reader (in-memory repository fixture) and a scripted
 * model named "codex". No network, no external AI, no GitHub. Prints one JSON line: { ran, result, calls }.
 */
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { claimNextSyncJob, createPrismaSyncStore } from "../lib/repo-index/prisma-store";
import { processJob, type GithubReader } from "../lib/repo-index/sync";
import { gitBlobSha, toEntries } from "../lib/repo-index/__fixtures__/repos";
import { claimNextAnalysisJob, createPrismaAnalysisStore } from "../lib/repo-ai/store";
import { processAnalysisJob } from "../lib/repo-ai/analyze";
import { overviewAnswer, scripted, stm32Answer, stm32Rich } from "../lib/repo-ai/__fixtures__/ai";

const url = process.env.E2E_DATABASE_URL;
if (!url || !/_e2e(\?|$)/.test(url)) throw new Error("E2E_DATABASE_URL (…_e2e) is required");
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
const WORKER = "e2e-m16-worker";
const blobs = new Map(Object.values(stm32Rich).map((t) => [gitBlobSha(t), t]));
const SHA = "a".repeat(40);

const github: GithubReader = {
  getBranch: async () => ({ sha: SHA, treeSha: "b".repeat(40) }),
  getTree: async () => ({ truncated: false, entries: toEntries(stm32Rich) }),
  getBlob: async (_o, _n, sha) => blobs.get(sha) ?? null,
};
const emptyOut = () => ({ understanding: { summary: "n/a", responsibilities: [], interfaces: [], mechanisms: [], dependencies: [] }, contributions: [] });
const calls: string[] = [];
const model = scripted("codex", ({ prompt }) => {
  calls.push(prompt.split("\n")[0].slice(0, 40));
  if (prompt.startsWith("Repository ")) return overviewAnswer();
  if (prompt.startsWith("Subsystem: Core ")) return stm32Answer();
  return emptyOut();
});

async function main() {
  const mode = process.argv[2];
  const now = () => new Date();
  const log = () => undefined;
  if (mode === "sync") {
    const job = await claimNextSyncJob(db, WORKER, now());
    if (!job) return { ran: false, result: null };
    const result = await processJob({ store: createPrismaSyncStore(db, WORKER), reader: () => github, now, log, knownSecrets: [] }, job);
    return { ran: true, result };
  }
  if (mode === "analyze") {
    const job = await claimNextAnalysisJob(db, WORKER, now());
    if (!job) return { ran: false, result: null };
    const result = await processAnalysisJob({ store: createPrismaAnalysisStore(db, WORKER), reader: () => ({ getBlob: github.getBlob }), provider: (n) => (n === "codex" ? model : null), now, log, knownSecrets: () => [] }, job);
    return { ran: true, result };
  }
  throw new Error("mode must be sync|analyze");
}
main().then((r) => { console.log(JSON.stringify({ ...r, calls })); return db.$disconnect(); }).catch(async (e) => { console.error(e); await db.$disconnect(); process.exit(1); });
