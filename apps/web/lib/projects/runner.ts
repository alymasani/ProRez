/**
 * Milestone 5D/5E: the desktop project executor.
 *
 * Claims one queued execution at a time with a PostgreSQL lease (expired leases
 * are recovered), heartbeats while working, and for each blueprint milestone:
 * agent authors files → workspace commit → sandbox install/build/test →
 * bounded repairs with the failure output → verified commit. A milestone is
 * complete only when its commands pass in the sandbox. After the last
 * milestone the deterministic QA gate (lib/projects/qa.ts) decides the outcome.
 */
import type { PrismaClient } from "../generated/prisma/client";
import { buildMilestonePrompt, claudeCodingAgent, fixtureCodingAgent, type CodingAgent } from "./agents";
import { projectConfigFromEnv, type ProjectConfig } from "./config";
import { notifyProject } from "./notify";
import { hygiene, knownSecretValues, parseTestSummary, qualityGate, requirementTrace, scanSecrets, scanUnsafe } from "./qa";
import { dockerAvailable, runSandboxStep, type StepName, type StepResult } from "./sandbox";
import type { Blueprint } from "./schemas";
import { transitionBuild, type BuildStatus } from "./state";
import { checkBudget, recordAiUsage } from "./usage";
import { commitAll, listFiles, prepareWorkspace, resetTo, workspacePath, workspaceSizeMb } from "./workspace";
import { resolveClaudeBinary } from "./providers/claude-cli";
import type { RunProcess } from "./process";
import { createIdleBackoff, createIntervalGate, createLaneWakeup, type LaneWakeup, type WorkerLane } from "../worker/backoff";

export type Log = (event: string, fields: Record<string, unknown>) => void;

export interface RunnerDeps {
  db: PrismaClient;
  owner: string;
  config: ProjectConfig;
  log?: Log;
  /** Overrides for tests: agent factory and process runner for the sandbox. */
  agentFor?: (provider: string, model: string | null) => CodingAgent;
  sandboxRun?: RunProcess;
  docker?: () => Promise<boolean>;
  knownSecrets?: string[];
  /** Worker shutdown: stops the agent/container and releases the lease (the execution resumes later). */
  shutdown?: AbortSignal;
}

class Stop extends Error { constructor(readonly kind: "cancelled" | "paused" | "lease_lost") { super(kind); } }

export async function claimExecution(db: PrismaClient, owner: string, config: ProjectConfig, now = new Date()): Promise<{ id: string; recovered: boolean } | null> {
  const until = new Date(now.getTime() + config.leaseMs);
  const rows = await db.$queryRaw<{ id: string; recovered: boolean }[]>`
    WITH candidate AS (
      SELECT id, (status <> 'queued') AS recovered FROM project_executions
      WHERE (status = 'queued' OR (status IN ('running', 'cancelling') AND lease_expires_at < ${now}))
        AND (SELECT count(*) FROM project_executions r WHERE r.status IN ('running', 'cancelling') AND r.lease_expires_at >= ${now}) < ${config.maxConcurrent}
      ORDER BY created_at, id FOR UPDATE SKIP LOCKED LIMIT 1
    )
    UPDATE project_executions e SET status = CASE WHEN e.status = 'cancelling' THEN 'cancelling' ELSE 'running' END,
      lease_owner = ${owner}, lease_expires_at = ${until}, heartbeat_at = ${now}, started_at = COALESCE(e.started_at, ${now}), updated_at = ${now}
    FROM candidate WHERE e.id = candidate.id RETURNING e.id, candidate.recovered`;
  return rows[0] ?? null;
}

async function event(db: PrismaClient, executionId: string, kind: string, message: string, extra: { level?: "info" | "warn" | "error"; milestone?: string | null; data?: object } = {}) {
  await db.projectExecutionEvent.create({ data: { executionId, kind, message: message.slice(0, 4000), level: extra.level ?? "info", milestone: extra.milestone ?? null, data: extra.data } });
}

/** Moves the build to `to` along allowed transitions (via `queued` when resuming). */
async function setPhase(db: PrismaClient, buildId: string, to: BuildStatus): Promise<boolean> {
  const b = await db.projectBuild.findUnique({ where: { id: buildId }, select: { status: true } });
  if (!b) return false;
  if (b.status === to) return true;
  let r = await transitionBuild(db, buildId, b.status as BuildStatus, to);
  if (!r.ok && to === "preparing_workspace" && ["implementing", "testing", "repairing", "awaiting_review"].includes(b.status)) {
    const q = await transitionBuild(db, buildId, b.status as BuildStatus, "queued");
    if (q.ok) r = await transitionBuild(db, buildId, "queued", to);
  }
  return r.ok;
}

export function agentForProvider(provider: string, model: string | null, env = process.env): CodingAgent {
  if (provider === "claude-code") return claudeCodingAgent({ model: model ?? "sonnet" });
  if (provider === "fixture") return fixtureCodingAgent({}, env.DATABASE_URL);
  throw new Error(`Unsupported coding agent "${provider}".`);
}

function formatFailures(results: StepResult[]): string {
  return results.filter((r) => r.exitCode !== 0 || r.error).map((r) => `$ ${r.command}\nexit ${r.exitCode}${r.error ? ` (${r.error})` : ""}\n${r.output.slice(-3500)}`).join("\n\n");
}

export async function runExecution(deps: RunnerDeps, executionId: string, recovered = false): Promise<"succeeded" | "failed" | "cancelled" | "paused" | "lost"> {
  const { db, owner, config } = deps;
  const log = deps.log ?? (() => undefined);
  const exec = await db.projectExecution.findUniqueOrThrow({ where: { id: executionId }, include: { blueprint: true, build: true } });
  const blueprint = exec.blueprint.content as unknown as Blueprint;
  const buildId = exec.buildId;
  const notify = (e: Parameters<typeof notifyProject>[1]["event"], detail: string, discriminator?: string) =>
    notifyProject(db, { userId: exec.userId, buildId, title: exec.build.title, event: e, detail, discriminator: discriminator ?? executionId });
  const controller = new AbortController();
  let stop: Stop | null = null;
  const beat = async () => {
    const now = new Date();
    const rows = await db.projectExecution.updateManyAndReturn({ where: { id: executionId, leaseOwner: owner }, data: { leaseExpiresAt: new Date(now.getTime() + config.leaseMs), heartbeatAt: now }, select: { cancelRequestedAt: true, status: true } }).catch(() => null);
    if (rows === null) return; // transient DB error: keep working; the lease outlives several beats
    if (!rows.length) { stop = new Stop("lease_lost"); controller.abort(); return; }
    if (rows[0].cancelRequestedAt || rows[0].status === "cancelling") { stop = new Stop("cancelled"); controller.abort(); }
  };
  const timer = setInterval(() => void beat(), config.heartbeatMs);
  const onShutdown = () => { stop = new Stop("lease_lost"); controller.abort(); };
  if (deps.shutdown?.aborted) onShutdown(); else deps.shutdown?.addEventListener("abort", onShutdown, { once: true });
  const check = () => { if (stop) throw stop; };
  const finish = async (status: "succeeded" | "failed" | "cancelled" | "paused", data: { error?: string } = {}) => {
    await db.projectExecution.updateMany({ where: { id: executionId, leaseOwner: owner }, data: {
      status, error: data.error?.slice(0, 2000) ?? null, leaseOwner: null, leaseExpiresAt: null,
      finishedAt: status === "paused" ? null : new Date(),
    } });
  };

  try {
    await beat();
    check();
    if (exec.status === "cancelling" || exec.cancelRequestedAt) throw new Stop("cancelled");
    if (!(await (deps.docker ?? dockerAvailable)())) {
      throw new Error("Docker is not available. Generated code only runs inside the sandbox, never on the host; start Docker Desktop and retry.");
    }
    const agent = (deps.agentFor ?? agentForProvider)(exec.agentProvider, exec.agentModel);
    if (agent.name === "claude-code" && !resolveClaudeBinary()) throw new Error("Claude Code CLI not found on this desktop (set PROREZ_CLAUDE_BIN).");

    if (!(await setPhase(db, buildId, "preparing_workspace"))) throw new Stop("cancelled");
    const dir = exec.workspacePath ?? await workspacePath(config.workspaceRoot, buildId, executionId);
    const brief = `# ${blueprint.title}\n\n${blueprint.summary}\n\nGenerated with ProRez Project Builder (AI-assisted). Milestones: ${blueprint.milestones.map((m) => m.title).join(" → ")}.\n`;
    const head = await prepareWorkspace(dir, brief);
    let verified = exec.verifiedCommit ?? head;
    if (exec.verifiedCommit && (recovered || exec.workspacePath)) {
      await resetTo(dir, exec.verifiedCommit);
      const planned = !recovered && ("continuedFrom" in (exec.usage as object) || "retryOf" in (exec.usage as object));
      await event(db, executionId, planned ? "resumed" : "recovered", `${planned ? "Continuing" : "Recovered; resuming"} from milestone ${exec.milestoneIndex + 1} at verified commit ${exec.verifiedCommit.slice(0, 8)}.`, { level: planned ? "info" : "warn" });
    }
    await db.projectExecution.update({ where: { id: executionId }, data: { workspacePath: dir, verifiedCommit: verified } });
    await event(db, executionId, "workspace_ready", `Workspace ready (agent: ${agent.name}${agent.model ? `/${agent.model}` : ""}; sandbox: docker, network ${blueprint.networkPermission === "registry" ? "registry for install only" : "none"}).`);
    // Effective milestone count honours a bounded run's limit (retries inherit it).
    const total = Math.min(blueprint.milestones.length, Number((exec.usage as { milestoneLimit?: number }).milestoneLimit ?? blueprint.milestones.length));
    const discarded = "continuedFrom" in (exec.usage as object) ? " Any earlier publication review was discarded because it covered an older commit." : "";
    if (!recovered) await notify("build_started", exec.milestoneIndex >= total
      ? `Re-running the final quality gate with ${agent.name}; all ${total} milestones are already verified and not regenerated.`
      : exec.milestoneIndex > 0
        ? `Implementation resumed with ${agent.name} at milestone ${exec.milestoneIndex + 1} of ${total}; ${exec.milestoneIndex} already verified and not regenerated.${discarded}`
        : `Implementation started with ${agent.name} (${total} milestones).`);

    const limit = Number((exec.usage as { milestoneLimit?: number }).milestoneLimit ?? blueprint.milestones.length);
    const completed = blueprint.milestones.slice(0, exec.milestoneIndex).map((m) => m.key);
    let repairsUsed = exec.repairs;
    let cost = Number((exec.usage as { costUsd?: number }).costUsd ?? 0);

    for (let i = exec.milestoneIndex; i < Math.min(limit, blueprint.milestones.length); i++) {
      const ms = blueprint.milestones[i];
      const fresh = await db.projectExecution.findUniqueOrThrow({ where: { id: executionId }, select: { pauseRequested: true, cancelRequestedAt: true } });
      if (fresh.cancelRequestedAt) throw new Stop("cancelled");
      if (fresh.pauseRequested) throw new Stop("paused");
      await db.projectExecution.update({ where: { id: executionId }, data: { currentMilestone: ms.key, milestoneIndex: i, attempt: 0 } });
      let failures: string | null = null;
      let passed = false;
      for (let attempt = 1; attempt <= 1 + config.maxRepairs; attempt++) {
        check();
        if (!(await setPhase(db, buildId, attempt === 1 ? "implementing" : "repairing"))) throw new Stop("cancelled");
        await db.projectExecution.update({ where: { id: executionId }, data: { attempt } });
        if (agent.name !== "fixture") {
          const budget = await checkBudget(db, exec.userId, config, config.agentBudgetUsd);
          if (budget) throw new Error(budget);
        }
        await event(db, executionId, "agent_started", `${attempt === 1 ? "Implementing" : `Repair attempt ${attempt - 1}`}: ${ms.title}.`, { milestone: ms.key });
        const prompt = buildMilestonePrompt(blueprint, ms, { files: await listFiles(dir), attempt, failures, completed });
        const r = await agent.run({ workspace: dir, prompt, timeoutMs: config.agentTimeoutMs, budgetUsd: config.agentBudgetUsd, signal: controller.signal, milestone: ms.key, attempt });
        cost += r.costUsd;
        await recordAiUsage(db, { userId: exec.userId, buildId, purpose: `agent:${ms.key}`, provider: agent.name, model: agent.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.costUsd });
        await db.projectExecution.update({ where: { id: executionId }, data: { usage: { ...(exec.usage as object), costUsd: Math.round(cost * 10_000) / 10_000 } } });
        check();
        await event(db, executionId, "agent_finished", r.ok ? `Agent finished: ${r.summary.slice(0, 600)}` : `Agent error: ${r.error}`, {
          level: r.ok ? "info" : "warn", milestone: ms.key, data: { costUsd: r.costUsd, denials: r.denials.slice(0, 10) },
        });
        const { commit, changed } = await commitAll(dir, `${ms.key} attempt ${attempt}: ${ms.title}`);
        await db.projectExecution.update({ where: { id: executionId }, data: { lastCommit: commit } });
        const size = await workspaceSizeMb(dir);
        if (size > config.maxWorkspaceMb) throw new Error(`Workspace is ${Math.round(size)} MB, above the ${config.maxWorkspaceMb} MB limit.`);
        if (!changed.length && attempt === 1) {
          failures = r.ok ? "The agent changed no files for this milestone." : `The agent failed: ${r.error}`;
          await event(db, executionId, "no_changes", failures, { level: "warn", milestone: ms.key });
          if (attempt <= config.maxRepairs) { repairsUsed++; continue; }
          break;
        }
        await setPhase(db, buildId, "testing");
        const steps: [StepName, string | null, boolean, number][] = [
          ["install", blueprint.commands.install, blueprint.networkPermission === "registry", config.installTimeoutMs],
          ["build", blueprint.commands.build, false, config.stepTimeoutMs],
          ["test", blueprint.commands.test, false, config.stepTimeoutMs],
        ];
        const results: StepResult[] = [];
        for (const [step, command, network, timeoutMs] of steps) {
          if (!command) continue;
          check();
          const res = await runSandboxStep({ workspace: dir, runtime: blueprint.runtime, step, command, network, timeoutMs, config, signal: controller.signal, run: deps.sandboxRun });
          results.push(res);
          const summary = step === "test" ? parseTestSummary(res.output) : { passed: null, failed: null, skipped: null };
          await db.projectTestResult.create({ data: { executionId, milestoneKey: ms.key, attempt, step, command, exitCode: res.exitCode, timedOut: res.timedOut, ...summary, durationMs: res.durationMs, outputTail: res.output.slice(-8000) } });
          if (res.aborted) throw stop ?? new Stop("cancelled");
          if (res.exitCode !== 0) break;
          if (step === "test" && !(summary.passed && summary.passed > 0 && !summary.failed)) {
            res.error = "The test command passed but no passing tests were detected. Every milestone needs real tests.";
            res.exitCode = res.exitCode === 0 ? 1 : res.exitCode;
            break;
          }
        }
        const allPassed = results.length > 0 && results.every((x) => x.exitCode === 0 && !x.error);
        if (allPassed) {
          // Dependency lockfiles written by the sandboxed install belong to the verified state.
          const locked = await commitAll(dir, `${ms.key}: dependency lockfile`);
          verified = locked.commit;
          completed.push(ms.key);
          await db.projectExecution.update({ where: { id: executionId }, data: { verifiedCommit: verified, lastCommit: verified, milestoneIndex: i + 1, repairs: repairsUsed } });
          await event(db, executionId, "milestone_verified", `Milestone verified: ${ms.title} (commit ${verified.slice(0, 8)}).`, { milestone: ms.key });
          await notify("milestone_completed", `Milestone ${i + 1}/${blueprint.milestones.length} verified: ${ms.title}.`, `${executionId}:${ms.key}`);
          passed = true;
          break;
        }
        failures = formatFailures(results);
        await event(db, executionId, "tests_failed", `Sandbox checks failed for ${ms.title} (attempt ${attempt}).`, { level: "warn", milestone: ms.key });
        if (attempt === 1) await notify("tests_failed", `Tests failed for "${ms.title}"; attempting a bounded repair (up to ${config.maxRepairs}).`, `${executionId}:${ms.key}`);
        if (attempt <= config.maxRepairs) repairsUsed++;
        await db.projectExecution.update({ where: { id: executionId }, data: { repairs: repairsUsed } });
      }
      if (!passed) {
        await resetTo(dir, verified).catch(() => undefined);
        const msg = `Repair attempts exhausted on milestone "${ms.title}". The workspace was reset to the last verified commit.`;
        await event(db, executionId, "repairs_exhausted", msg, { level: "error", milestone: ms.key });
        await finish("failed", { error: msg });
        await setPhase(db, buildId, "failed");
        await notify("repairs_exhausted", `${msg} Review the logs and retry in ProRez.`);
        return "failed";
      }
    }

    // 5E final quality gate on the verified commit, with bounded repairs (e.g. credential-shaped test fixtures).
    if (!(await setPhase(db, buildId, "testing"))) throw new Error("The project changed state during the build; stopping before the quality gate.");
    const plannedKeys = blueprint.milestones.slice(0, limit).map((m) => m.key);
    const trace = requirementTrace(blueprint, new Set(completed));
    let finalResults: StepResult[] = [];
    let finalTest!: StepResult;
    let secrets: Awaited<ReturnType<typeof scanSecrets>> = [];
    let unsafe: Awaited<ReturnType<typeof scanUnsafe>> = [];
    let hyg!: Awaited<ReturnType<typeof hygiene>>;
    let gate!: ReturnType<typeof qualityGate>;
    for (let round = 1; round <= 1 + config.maxRepairs; round++) {
      check();
      finalResults = [];
      if (blueprint.commands.lint) finalResults.push(await runSandboxStep({ workspace: dir, runtime: blueprint.runtime, step: "lint", command: blueprint.commands.lint, network: false, timeoutMs: config.stepTimeoutMs, config, signal: controller.signal, run: deps.sandboxRun }));
      finalTest = await runSandboxStep({ workspace: dir, runtime: blueprint.runtime, step: "test", command: blueprint.commands.test, network: false, timeoutMs: config.stepTimeoutMs, config, signal: controller.signal, run: deps.sandboxRun });
      finalResults.push(finalTest);
      for (const res of finalResults) {
        const summary = res.step === "test" ? parseTestSummary(res.output) : { passed: null, failed: null, skipped: null };
        await db.projectTestResult.create({ data: { executionId, milestoneKey: "final", attempt: round, step: res.step, command: res.command, exitCode: res.exitCode, timedOut: res.timedOut, ...summary, durationMs: res.durationMs, outputTail: res.output.slice(-8000) } });
      }
      // Tests may leave untracked artifacts; the reviewed/publishable state is exactly the verified commit.
      await resetTo(dir, verified);
      secrets = await scanSecrets(dir, deps.knownSecrets ?? knownSecretValues());
      unsafe = await scanUnsafe(dir);
      hyg = await hygiene(dir);
      gate = qualityGate({
        build: null, lint: blueprint.commands.lint ? { exitCode: finalResults[0].exitCode } : null,
        tests: { exitCode: finalTest.exitCode, summary: parseTestSummary(finalTest.output), timedOut: finalTest.timedOut },
        secrets, unsafe, hygiene: hyg, repairsLeft: 1 + config.maxRepairs - round,
        untracedRequirements: trace.filter((t) => t.status !== "verified" && t.milestones.some((k) => plannedKeys.includes(k))).map((t) => t.skill),
      });
      const repairable = gate.outcome === "needs_repair" || (gate.outcome === "failed" && secrets.some((s) => s.severity === "high") && !secrets.some((s) => s.rule === "prorez-secret-value"));
      if (!repairable || round > config.maxRepairs) break;
      // Bounded final repair: the agent gets the exact findings; the full build + test must pass again.
      await event(db, executionId, "final_repair", `Quality gate ${gate.outcome.replaceAll("_", " ")}: repair round ${round}. ${gate.reasons.join(" ")}`, { level: "warn" });
      const failureText = [
        ...gate.reasons,
        ...secrets.map((s) => `${s.file}:${s.line} ${s.rule}`),
        "Credential-shaped strings must not be committed, even in tests or fixtures (GitHub push protection rejects them). Build test secrets at runtime (for example by concatenating fragments) or use values that cannot match real credential formats, and keep every test's coverage.",
        finalTest.exitCode !== 0 ? finalTest.output.slice(-3500) : "",
      ].filter(Boolean).join("\n");
      const r = await agent.run({ workspace: dir, prompt: buildMilestonePrompt(blueprint, blueprint.milestones[Math.min(limit, blueprint.milestones.length) - 1], { files: await listFiles(dir), attempt: round + 1, failures: failureText, completed }), timeoutMs: config.agentTimeoutMs, budgetUsd: config.agentBudgetUsd, signal: controller.signal, milestone: "final", attempt: round });
      cost += r.costUsd;
      await recordAiUsage(db, { userId: exec.userId, buildId, purpose: "agent:final-repair", provider: agent.name, model: agent.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.costUsd });
      await db.projectExecution.update({ where: { id: executionId }, data: { usage: { ...(exec.usage as object), costUsd: Math.round(cost * 10_000) / 10_000 }, repairs: { increment: 1 } } });
      await event(db, executionId, "agent_finished", r.ok ? `Final repair: ${r.summary.slice(0, 600)}` : `Agent error: ${r.error}`, { level: r.ok ? "info" : "warn", data: { costUsd: r.costUsd } });
      const { commit } = await commitAll(dir, `final-repair ${round}: quality gate findings`);
      const steps: [StepName, string | null, boolean, number][] = [
        ["install", blueprint.commands.install, blueprint.networkPermission === "registry", config.installTimeoutMs],
        ["build", blueprint.commands.build, false, config.stepTimeoutMs],
        ["test", blueprint.commands.test, false, config.stepTimeoutMs],
      ];
      let ok = true;
      for (const [step, command, network, timeoutMs] of steps) {
        if (!command) continue;
        const res = await runSandboxStep({ workspace: dir, runtime: blueprint.runtime, step, command, network, timeoutMs, config, signal: controller.signal, run: deps.sandboxRun });
        const summary = step === "test" ? parseTestSummary(res.output) : { passed: null, failed: null, skipped: null };
        await db.projectTestResult.create({ data: { executionId, milestoneKey: "final-repair", attempt: round, step, command, exitCode: res.exitCode, timedOut: res.timedOut, ...summary, durationMs: res.durationMs, outputTail: res.output.slice(-8000) } });
        if (res.aborted) throw stop ?? new Stop("cancelled");
        if (res.exitCode !== 0 || (step === "test" && !(summary.passed && !summary.failed))) { ok = false; break; }
      }
      if (ok) {
        verified = (await commitAll(dir, "final-repair: dependency lockfile")).commit;
        await db.projectExecution.update({ where: { id: executionId }, data: { verifiedCommit: verified, lastCommit: verified } });
      } else {
        await db.projectExecution.update({ where: { id: executionId }, data: { lastCommit: commit } });
        await event(db, executionId, "tests_failed", `Final repair round ${round} broke the build or tests; keeping the last verified commit.`, { level: "warn" });
        await resetTo(dir, verified);
      }
    }
    const partial = limit < blueprint.milestones.length;
    await db.projectQualityReview.create({ data: {
      executionId, outcome: gate.outcome, trace: trace as object,
      checks: { finalTest: { exitCode: finalTest.exitCode, ...parseTestSummary(finalTest.output) }, lint: blueprint.commands.lint ? finalResults[0].exitCode : null, hygiene: hyg, verifiedMilestones: completed, plannedMilestones: blueprint.milestones.length, partialRun: partial, commit: verified } as object,
      findings: { reasons: gate.reasons, warnings: [...gate.warnings, ...(partial ? [`Only ${limit} of ${blueprint.milestones.length} milestones were run (bounded run).`] : [])], secrets: secrets.slice(0, 50), unsafe: unsafe.slice(0, 50) } as object,
      reviewProvider: "deterministic",
    } });
    await event(db, executionId, "quality_gate", `Quality gate: ${gate.outcome.replaceAll("_", " ")}. ${[...gate.reasons, ...gate.warnings].join(" ")}`.trim(), { level: gate.outcome.startsWith("passed") ? "info" : "warn" });
    if (gate.outcome === "failed" || gate.outcome === "needs_repair") {
      await finish("failed", { error: gate.reasons.join(" ") });
      await setPhase(db, buildId, "failed");
      await notify("repairs_exhausted", `Final quality gate failed: ${gate.reasons.join(" ")}`);
      return "failed";
    }
    await finish("succeeded");
    if (!(await setPhase(db, buildId, "awaiting_review"))) {
      // Never leave an execution "succeeded" while the build shows a stale phase (seen live 2026-11-25).
      await event(db, executionId, "state_error", "The build could not be moved to awaiting review; check its status.", { level: "error" });
    }
    await notify("ready_for_review", `Ready for your review. Quality gate: ${gate.outcome.replaceAll("_", " ")}; ${completed.length}/${blueprint.milestones.length} milestones verified; final tests: ${parseTestSummary(finalTest.output).passed ?? 0} passed.`);
    return "succeeded";
  } catch (e) {
    const s = e instanceof Stop ? e : stop;
    if (s?.kind === "lease_lost") {
      log("project_lease_lost", { executionId });
      // Shutdown: hand the execution back at once so the next worker resumes from the verified commit.
      if (deps.shutdown?.aborted) await db.projectExecution.updateMany({ where: { id: executionId, leaseOwner: owner }, data: { leaseExpiresAt: new Date(0) } }).catch(() => undefined);
      return "lost";
    }
    if (s?.kind === "paused") {
      await event(db, executionId, "paused", "Paused at a milestone boundary.");
      await db.projectExecution.updateMany({ where: { id: executionId, leaseOwner: owner }, data: { status: "paused", pauseRequested: false, leaseOwner: null, leaseExpiresAt: null } });
      return "paused";
    }
    if (s?.kind === "cancelled") {
      await event(db, executionId, "cancelled", "Cancelled by the owner; the agent and sandbox were stopped.", { level: "warn" });
      await finish("cancelled");
      const b = await db.projectBuild.findUnique({ where: { id: buildId }, select: { status: true } });
      if (b && b.status !== "cancelled") await transitionBuild(db, buildId, b.status as BuildStatus, "cancelled");
      return "cancelled";
    }
    const message = e instanceof Error ? e.message : String(e);
    log("project_execution_failed", { executionId, error: message.slice(0, 300) });
    await event(db, executionId, "error", message, { level: "error" }).catch(() => undefined);
    await finish("failed", { error: message });
    await setPhase(db, buildId, "failed");
    // Failures outside the repair loop (sandbox unavailable, budget, crash) must be reported too.
    await notify("build_failed", `Build failed: ${message.slice(0, 300)}`).catch(() => undefined);
    return "failed";
  } finally {
    clearInterval(timer);
    deps.shutdown?.removeEventListener("abort", onShutdown);
  }
}

/** Desktop worker lane: planning tasks and executions (one at a time by default). */
export function startProjectWorker(
  db: PrismaClient,
  owner: string,
  log: Log,
  deps: Partial<RunnerDeps> & { wakeup?: LaneWakeup<WorkerLane> } = {},
) {
  const config = deps.config ?? projectConfigFromEnv();
  const abort = new AbortController();
  const wakeup = deps.wakeup ?? createLaneWakeup<WorkerLane>();
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const execBackoff = createIdleBackoff({ baseMs: 5_000, maxMs: 60_000 });
  const taskBackoff = createIdleBackoff({ baseMs: 5_000, maxMs: 60_000 });
  const taskStaleGate = createIntervalGate(60_000);
  const execLoop = (async () => {
    while (!abort.signal.aborted) {
      let worked = false;
      try {
        const claim = await claimExecution(db, owner, config);
        if (claim) {
          worked = true;
          log("project_execution_claimed", { executionId: claim.id, recovered: claim.recovered });
          const outcome = await runExecution({ db, owner, config, log, ...deps, shutdown: abort.signal }, claim.id, claim.recovered);
          log("project_execution_finished", { executionId: claim.id, outcome });
          execBackoff.reset();
          continue;
        }
      } catch (e) { log("project_execution_loop_error", { error: e instanceof Error ? e.message.slice(0, 200) : String(e) }); }
      const woken = await wakeup.wait("projects", execBackoff.next(worked), abort.signal);
      if (woken) execBackoff.reset();
    }
  })();
  const taskLoop = (async () => {
    const { processNextTask } = await import("./tasks");
    while (!abort.signal.aborted) {
      let worked = false;
      try {
        if (await processNextTask(db, owner, config, log, { sweepStale: taskStaleGate.due() })) {
          worked = true;
          taskBackoff.reset();
          continue;
        }
      } catch (e) { log("project_task_loop_error", { error: e instanceof Error ? e.message.slice(0, 200) : String(e) }); }
      const woken = await wakeup.wait("projects", taskBackoff.next(worked), abort.signal);
      if (woken) taskBackoff.reset();
    }
  })();
  return { async stop() { abort.abort(); await Promise.race([Promise.all([execLoop, taskLoop]), sleep(10_000)]); } };
}
