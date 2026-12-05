/**
 * Deterministic single-step worker runner for the M14A Playwright E2E suite.
 * Runs in its own process via `npx tsx e2e/m14a-worker-step.ts` (just like
 * the real background worker) against E2E_DATABASE_URL with a deterministic
 * fake AI provider (zero live AI spend) and real Chromium PDF layout measurement.
 */
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { createLocalStore } from "../lib/documents/store";
import { PrismaClient } from "../lib/generated/prisma/client";
import type { GenerateRequest, GenerateResult, StudioProvider } from "../lib/studio/providers";
import { processNextStudioTask } from "../lib/studio/worker";
import { HIRING_CATEGORIES, LETTER_CATEGORIES } from "../lib/intelligence/config";

const url = process.env.E2E_DATABASE_URL;
if (!url) throw new Error("E2E_DATABASE_URL is required");

const level = Number(process.env.M14A_FAKE_LEVEL ?? "3");
const letterLevel = Number(process.env.M14A_FAKE_LETTER_LEVEL ?? "4");
const failReview = process.env.M14A_FAKE_FAIL === "1";
const storeDir = process.env.M14B_STORE_DIR;

const calls: string[] = [];

const findAlias = (prompt: string, prefix: "A" | "E", needle: string): string => {
  const re = new RegExp(`\\b(${prefix}\\d+)\\b`);
  const line = prompt.split("\n").find((l) => re.test(l) && l.includes(needle));
  return line?.match(re)?.[1] ?? `${prefix}0`;
};

const provider: StudioProvider = {
  name: "codex",
  model: "gpt-6.2-sol",
  async generate<T>(req: GenerateRequest<T>): Promise<GenerateResult<T>> {
    const usage = { provider: "codex", model: "gpt-6.2-sol", requestedModel: "gpt-6.2-sol", modelVerified: false, effort: "medium", inputTokens: 120, outputTokens: 60, costUsd: 0, costNote: "e2e-fake" };
    const a = (start: string) => new RegExp(`(A\\d+): ${start}`).exec(req.prompt)?.[1] ?? findAlias(req.prompt, "A", start);
    let out: unknown;
    const isFresh =
      req.system.includes("construct ONE complete, job-specific résumé from scratch") ||
      (req.prompt.includes('"sectionOrder"') && (req.system.includes("You are a technical résumé editor") || req.prompt.includes("Return the complete updated résumé")));
    if (isFresh) {
      calls.push("fresh_generate");
      if (failReview) return { ok: false, error: "simulated e2e generation outage", usage };
      const eNorth = findAlias(req.prompt, "E", "Northwind Energy");
      const a1 = findAlias(req.prompt, "A", "Cut report generation time");
      const a2 = findAlias(req.prompt, "A", "Built dashboards on PostgreSQL");
      out = {
        strategy: {
          roleFocus: "Python and PostgreSQL Data Engineering Pipelines",
          lead: [a1, a2],
          excluded: [],
          spacePlan: "Lead with Northwind Energy ETL optimization and PostgreSQL dashboards.",
          risks: [],
        },
        summary: { include: false, text: null, sources: [], reason: "Omitted so verified engineering impact leads." },
        sectionOrder: ["education", "experience", "skills"],
        entries: [{
          entry: eNorth,
          reason: "Directly proves Python ETL and PostgreSQL dashboard delivery.",
          technologies: ["Python", "PostgreSQL"],
          bullets: [
            { text: "Cut report generation time from 2 minutes to 15 seconds by rewriting Python ETL jobs", sources: [a1] },
            { text: "Built dashboards on PostgreSQL data used by 3 teams", sources: [a2] },
          ],
        }],
        skills: [{ group: "Data & Languages", items: ["Python", "PostgreSQL"] }],
        awards: [],
        gaps: [{ requirement: "Kubernetes", importance: "preferred", note: "No verified Kubernetes evidence in master record." }],
      };
    } else if (req.system.startsWith("You are reviewing a résumé")) {
      calls.push("review");
      if (failReview) return { ok: false, error: "simulated e2e provider outage", usage };
      const loc = (start: string) => new RegExp(`\\[(X\\d+\\.\\d+)\\] ${start}`).exec(req.prompt)?.[1] ?? "X0.0";
      out = {
        categories: Object.fromEntries(HIRING_CATEGORIES.map((k) => [k, { level, rationale: "Clear engineering impact.", locators: [] }])),
        assessment: "Relevant data engineering experience with measurable impact.",
        strengths: [],
        weaknesses: [],
        underrepresented: [],
        uncertainty: "Deterministic E2E reviewer.",
        recommendations: [{
          title: "Lead with the ETL speed-up",
          issueType: "weak_bullet",
          priority: "high",
          explanation: "State the Python ETL rewrite and measured 8x speed-up up front.",
          improves: ["impact"],
          action: null,
          tradeoffs: null,
          confirmations: [],
          operations: [{
            op: "replace_bullet",
            target: loc("Cut report"),
            targets: [],
            text: "Rewrote Python ETL jobs, cutting report generation from 2 minutes to 15 seconds",
            sources: [a("Cut report")],
            bullets: [],
            skills: [],
          }],
        }],
      };
    } else if (req.system.startsWith("You review a cover letter")) {
      calls.push("letter-review");
      out = {
        categories: Object.fromEntries(LETTER_CATEGORIES.map((k) => [k, { level: letterLevel, rationale: "Focused and authentic." }])),
        assessment: "Clear connection to Acme Analytics pipelines.",
        issues: [],
        uncertainty: "Deterministic E2E letter reviewer.",
        recommendations: [],
      };
    } else {
      calls.push("other");
      out = {};
    }
    const parsed = req.schema.safeParse(out);
    return parsed.success ? { ok: true, value: parsed.data, usage } : { ok: false, error: `schema: ${parsed.error.message.slice(0, 300)}`, usage };
  },
};

async function main() {
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    const ran = await processNextStudioTask(db, "e2e-worker-m14a", () => undefined, {
      provider: () => provider,
      ...(storeDir ? { store: createLocalStore(storeDir) } : {}),
      buildId: "e2e-m14b",
    });
    process.stdout.write(JSON.stringify({ ran, calls }) + "\n");
  } finally {
    await db.$disconnect();
  }
}

void main();
