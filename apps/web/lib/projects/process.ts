/**
 * Child-process runner for the Project Builder: argument arrays only (never a
 * shell), explicit environment, wall-clock timeout, cancellation via
 * AbortSignal, and whole-process-group termination so no agent or container
 * client outlives its execution.
 */
import { spawn, type ChildProcess } from "node:child_process";

export interface ProcessResult { code: number | null; stdout: string; stderr: string; timedOut: boolean; aborted: boolean; durationMs: number }
export interface ProcessOptions {
  cwd?: string;
  env: Record<string, string>;
  timeoutMs: number;
  signal?: AbortSignal;
  input?: string;
  /** Keep only the last N characters of each stream. */
  maxOutput?: number;
  onSpawn?: (pid: number) => void;
}
export type RunProcess = (command: string, args: readonly string[], options: ProcessOptions) => Promise<ProcessResult>;

export const runProcess: RunProcess = (command, args, o) => new Promise((resolve) => {
  const started = Date.now();
  const max = o.maxOutput ?? 200_000;
  let stdout = "";
  let stderr = "";
  let timedOut = false;
  let aborted = false;
  const child: ChildProcess = spawn(command, [...args], { cwd: o.cwd, env: o.env as NodeJS.ProcessEnv, detached: true, stdio: ["pipe", "pipe", "pipe"] });
  if (child.pid) o.onSpawn?.(child.pid);
  const kill = () => {
    if (!child.pid) return;
    try { process.kill(-child.pid, "SIGTERM"); } catch { /* already gone */ }
    setTimeout(() => { try { process.kill(-child.pid!, "SIGKILL"); } catch { /* gone */ } }, 3000).unref();
  };
  const timer = setTimeout(() => { timedOut = true; kill(); }, o.timeoutMs);
  const onAbort = () => { aborted = true; kill(); };
  if (o.signal?.aborted) onAbort(); else o.signal?.addEventListener("abort", onAbort, { once: true });
  child.stdout?.on("data", (d: Buffer) => { stdout = (stdout + d.toString("utf8")).slice(-max); });
  child.stderr?.on("data", (d: Buffer) => { stderr = (stderr + d.toString("utf8")).slice(-max); });
  child.stdin?.end(o.input ?? "");
  let settled = false;
  const done = (code: number | null) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    o.signal?.removeEventListener("abort", onAbort);
    resolve({ code, stdout, stderr, timedOut, aborted, durationMs: Date.now() - started });
  };
  child.on("error", (e) => { stderr += `\n${e.message}`; done(null); });
  child.on("close", (code) => done(code));
});
