/**
 * Runs generated-project commands inside Docker. Generated code NEVER runs on
 * the host: if Docker is unavailable the step fails closed.
 *
 * Container policy: only the workspace is mounted (/work); `--network none`
 * except an approved dependency-install step; all capabilities dropped;
 * no-new-privileges; non-root user; read-only root filesystem with a tmpfs
 * /tmp; memory/CPU/PID limits; an empty environment apart from tool caches;
 * `docker kill` on timeout or cancellation.
 */
import { randomBytes } from "node:crypto";
import { runProcess, type RunProcess } from "./process";
import type { ProjectConfig } from "./config";
import type { Runtime } from "./archetypes";

export const RUNTIME_IMAGES: Record<Runtime, string> = {
  node: "node:22-bookworm-slim",
  python: "python:3.12-slim",
  go: "golang:1.23-bookworm",
  rust: "rust:1-slim",
};

/** Tool caches live inside the workspace so offline steps can reuse what install fetched. */
const RUNTIME_ENV: Record<Runtime, Record<string, string>> = {
  node: { npm_config_cache: "/work/.cache/npm", npm_config_update_notifier: "false", CI: "true" },
  python: { PIP_CACHE_DIR: "/work/.cache/pip", PYTHONDONTWRITEBYTECODE: "1", CI: "true" },
  go: { GOMODCACHE: "/work/.cache/gomod", GOCACHE: "/tmp/gocache", GOFLAGS: "-mod=mod", GOTOOLCHAIN: "local", CI: "true" },
  rust: { CARGO_HOME: "/work/.cache/cargo", CARGO_TARGET_DIR: "/work/target", CI: "true" },
};

export type StepName = "install" | "build" | "lint" | "typecheck" | "test" | "benchmark";
export interface StepResult { step: StepName; command: string; exitCode: number | null; timedOut: boolean; aborted: boolean; output: string; durationMs: number; error: string | null }

const DOCKER = "docker";
const dockerEnv = (): Record<string, string> => ({ PATH: `/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin`, HOME: process.env.HOME ?? "/tmp" });

export async function dockerAvailable(run: RunProcess = runProcess): Promise<boolean> {
  const r = await run(DOCKER, ["version", "--format", "{{.Server.Version}}"], { env: dockerEnv(), timeoutMs: 15_000 });
  return r.code === 0 && /\d/.test(r.stdout);
}

export function sandboxArgs(o: { name: string; workspace: string; runtime: Runtime; command: string; network: boolean; config: Pick<ProjectConfig, "memory" | "cpus" | "pids">; uid?: number; gid?: number }): string[] {
  const env = { HOME: "/tmp", ...RUNTIME_ENV[o.runtime] };
  return [
    "run", "--rm", "--name", o.name,
    "--network", o.network ? "bridge" : "none",
    "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges",
    "--user", `${o.uid ?? 1000}:${o.gid ?? 1000}`,
    "--read-only",
    "--tmpfs", "/tmp:rw,exec,nosuid,size=1024m",
    "--memory", o.config.memory, "--memory-swap", o.config.memory,
    "--cpus", o.config.cpus,
    "--pids-limit", String(o.config.pids),
    "-v", `${o.workspace}:/work:rw`,
    "-w", "/work",
    ...Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
    RUNTIME_IMAGES[o.runtime],
    "sh", "-c", o.command,
  ];
}

export async function runSandboxStep(o: {
  workspace: string; runtime: Runtime; step: StepName; command: string; network: boolean; timeoutMs: number;
  config: Pick<ProjectConfig, "memory" | "cpus" | "pids">; signal?: AbortSignal; run?: RunProcess;
}): Promise<StepResult> {
  const run = o.run ?? runProcess;
  const name = `prorez-sbx-${randomBytes(6).toString("hex")}`;
  const r = await run(DOCKER, sandboxArgs({ ...o, name, uid: process.getuid?.(), gid: process.getgid?.() }), {
    env: dockerEnv(), timeoutMs: o.timeoutMs, signal: o.signal, maxOutput: 60_000,
  });
  if (r.timedOut || r.aborted) await run(DOCKER, ["kill", name], { env: dockerEnv(), timeoutMs: 20_000 }).catch(() => undefined);
  const output = `${r.stdout}${r.stderr ? `\n${r.stderr}` : ""}`.slice(-20_000);
  const dockerFailure = r.code === 125 || (r.code === null && !r.timedOut && !r.aborted);
  return {
    step: o.step, command: o.command, exitCode: r.code, timedOut: r.timedOut, aborted: r.aborted, output, durationMs: r.durationMs,
    error: r.timedOut ? `Timed out after ${Math.round(o.timeoutMs / 1000)} s.` : r.aborted ? "Cancelled." : dockerFailure ? `The sandbox could not start: ${r.stderr.slice(-300)}` : null,
  };
}
