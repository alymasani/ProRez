/**
 * Per-execution project workspaces: a directory under PROREZ_WORKSPACE_ROOT
 * (never inside the ProRez repository) holding its own git repository. Git runs
 * with hooks disabled and a fixed identity; history belongs to the generated
 * project only.
 */
import { existsSync } from "node:fs";
import { mkdir, readdir, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { runProcess, type RunProcess } from "./process";

const GITIGNORE = ["node_modules/", ".venv/", "target/", ".cache/", "__pycache__/", "*.pyc", ".pytest_cache/", "dist/", "coverage/", ".env", ".env.*", ""].join("\n");

const gitEnv = (): Record<string, string> => ({
  PATH: "/usr/bin:/bin:/opt/homebrew/bin", HOME: process.env.HOME ?? "/tmp",
  GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0",
});

export async function git(dir: string, args: string[], run: RunProcess = runProcess) {
  const r = await run("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.name=ProRez Project Builder", "-c", "user.email=project-builder@prorez.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, env: gitEnv(), timeoutMs: 60_000 });
  if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr.slice(-300)}`);
  return r.stdout.trim();
}

/** Resolves and validates the workspace directory for an execution. */
export async function workspacePath(root: string, buildId: string, executionId: string, repoRoot = process.cwd()): Promise<string> {
  if (!/^[0-9a-f-]{36}$/.test(buildId) || !/^[0-9a-f-]{36}$/.test(executionId)) throw new Error("Invalid workspace identifiers.");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const realRoot = await realpath(root);
  // turbopackIgnore: a runtime-only path; without the hint the bundler's file tracer tries to include the whole tree.
  const repo = await realpath(path.resolve(/*turbopackIgnore: true*/ repoRoot, "..", "..")).catch(() => path.resolve(/*turbopackIgnore: true*/ repoRoot));
  if (realRoot === repo || realRoot.startsWith(`${repo}${path.sep}`)) throw new Error("PROREZ_WORKSPACE_ROOT must be outside the ProRez repository.");
  if (realRoot === process.env.HOME) throw new Error("PROREZ_WORKSPACE_ROOT must be a dedicated directory, not your home directory.");
  const dir = path.join(realRoot, buildId, executionId);
  if (!dir.startsWith(`${realRoot}${path.sep}`)) throw new Error("Workspace escaped its root.");
  return dir;
}

export async function prepareWorkspace(dir: string, readme: string, run: RunProcess = runProcess): Promise<string> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!existsSync(path.join(dir, ".git"))) {
    await git(dir, ["init", "-q", "-b", "main"], run);
    await writeFile(path.join(dir, ".gitignore"), GITIGNORE);
    if (!existsSync(path.join(dir, "PROJECT_BRIEF.md"))) await writeFile(path.join(dir, "PROJECT_BRIEF.md"), readme);
    await git(dir, ["add", "-A"], run);
    await git(dir, ["commit", "-q", "-m", "Project brief"], run);
  }
  return git(dir, ["rev-parse", "HEAD"], run);
}

/** Commits all changes; returns the commit and the changed paths (empty when nothing changed). */
export async function commitAll(dir: string, message: string, run: RunProcess = runProcess): Promise<{ commit: string; changed: string[] }> {
  const status = await git(dir, ["status", "--porcelain"], run);
  const changed = status.split("\n").filter(Boolean).map((l) => l.slice(3));
  if (changed.length) {
    await git(dir, ["add", "-A"], run);
    await git(dir, ["commit", "-q", "-m", message.slice(0, 200)], run);
  }
  return { commit: await git(dir, ["rev-parse", "HEAD"], run), changed };
}

/** Restores the last verified state after a crash or failed attempt (ignored dependency caches are kept). */
export async function resetTo(dir: string, commit: string, run: RunProcess = runProcess) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("Invalid commit.");
  await git(dir, ["reset", "-q", "--hard", commit], run);
  await git(dir, ["clean", "-q", "-fd"], run);
}

export async function listFiles(dir: string, limit = 400): Promise<string[]> {
  const out: string[] = [];
  const skip = new Set([".git", "node_modules", ".venv", "target", ".cache", "__pycache__", ".pytest_cache", "dist", "coverage"]);
  async function walk(rel: string) {
    if (out.length >= limit) return;
    for (const e of await readdir(path.join(dir, rel), { withFileTypes: true })) {
      if (skip.has(e.name) || e.isSymbolicLink()) continue;
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) out.push(p);
      if (out.length >= limit) return;
    }
  }
  await walk("");
  return out.sort();
}

/** Total size in MB, including dependency caches (enforces the workspace cap). */
export async function workspaceSizeMb(dir: string): Promise<number> {
  let bytes = 0;
  async function walk(p: string) {
    for (const e of await readdir(p, { withFileTypes: true })) {
      const q = path.join(p, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) await walk(q);
      else if (e.isFile()) bytes += (await stat(q)).size;
    }
  }
  await walk(dir);
  return bytes / 1_048_576;
}
