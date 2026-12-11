/**
 * Claude Code headless invocation (documented `claude -p` print mode).
 *
 * Security posture (docs/MILESTONE_5_ARCHITECTURE.md):
 * - stripped environment: HOME/PATH/USER/LANG/TMPDIR only, never ProRez's
 *   database, Supabase, Telegram or AI secrets;
 * - `--setting-sources ""` and `--strict-mcp-config`: no user/project settings,
 *   hooks or MCP servers;
 * - an explicit tool list and `--permission-mode dontAsk`: anything not
 *   pre-allowed is denied (verified: reads outside the workspace are refused);
 * - `--max-budget-usd` per call, a wall-clock timeout, and process-group kill.
 * Uses the owner's existing Claude Code login; no tokens are read or copied.
 */
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { runProcess, type RunProcess } from "../process";

export interface ClaudeCall {
  prompt: string;
  cwd: string;
  /** Built-in tools to expose ("" = none). */
  tools: string[];
  /** Permission allowlist entries, e.g. "Read(./**)". */
  allow: string[];
  jsonSchema?: object;
  systemPrompt?: string;
  model: string;
  maxBudgetUsd: number;
  timeoutMs: number;
  signal?: AbortSignal;
  onSpawn?: (pid: number) => void;
}

export interface ClaudeResult {
  ok: boolean;
  result: string;
  structured: unknown;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  turns: number;
  denials: { tool: string; input: string }[];
  error: string | null;
  timedOut: boolean;
  aborted: boolean;
  model: string;
}

/** Finds the CLI: PROREZ_CLAUDE_BIN, then VS Code extension binary, then ~/.local/bin, then PATH (Windows .exe aware). */
export function resolveClaudeBinary(env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  if (env.PROREZ_CLAUDE_BIN) return existsSync(env.PROREZ_CLAUDE_BIN) ? env.PROREZ_CLAUDE_BIN : null;
  const names = process.platform === "win32" ? ["claude.exe", "claude"] : ["claude"];
  const ext = path.join(homedir(), ".vscode", "extensions");
  try {
    const dirs = readdirSync(ext).filter((d) => d.startsWith("anthropic.claude-code-"))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const d of dirs) {
      for (const n of names) {
        const bin = path.join(ext, d, "resources", "native-binary", n);
        if (existsSync(bin)) return bin;
      }
    }
  } catch { /* no extensions dir */ }
  for (const n of names) {
    const localBin = path.join(homedir(), ".local", "bin", n);
    if (existsSync(localBin)) return localBin;
  }
  for (const dir of (env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    for (const n of names) {
      const bin = path.join(dir, n);
      if (existsSync(bin)) return bin;
    }
  }
  return null;
}

/** The only environment a Claude process receives. */
export function sanitizedEnv(env: Readonly<Record<string, string | undefined>> = process.env): Record<string, string> {
  const out: Record<string, string> = {
    HOME: env.HOME ?? homedir(),
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin",
    LANG: env.LANG ?? "en_US.UTF-8",
  };
  if (env.USER) out.USER = env.USER;
  if (env.TMPDIR) out.TMPDIR = env.TMPDIR;
  return out;
}

export function buildClaudeArgs(c: ClaudeCall): string[] {
  const args = [
    "-p", c.prompt,
    "--output-format", "json",
    "--tools", c.tools.join(","),
    "--permission-mode", "dontAsk",
    "--setting-sources", "",
    "--strict-mcp-config",
    "--no-session-persistence",
    "--max-budget-usd", String(c.maxBudgetUsd),
    "--model", c.model,
  ];
  if (c.allow.length) args.push("--allowedTools", ...c.allow);
  if (c.jsonSchema) args.push("--json-schema", JSON.stringify(c.jsonSchema));
  if (c.systemPrompt) args.push("--append-system-prompt", c.systemPrompt);
  return args;
}

export function parseClaudeOutput(stdout: string, model: string): Omit<ClaudeResult, "timedOut" | "aborted"> {
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(stdout.trim().split("\n").filter(Boolean).at(-1) ?? "{}");
  } catch {
    return { ok: false, result: "", structured: null, costUsd: 0, inputTokens: 0, outputTokens: 0, turns: 0, denials: [], error: "Claude Code returned non-JSON output.", model };
  }
  const usage = (d.usage ?? {}) as Record<string, number>;
  const denials = Array.isArray(d.permission_denials) ? (d.permission_denials as { tool_name?: string; tool_input?: unknown }[]).map((x) => ({ tool: String(x.tool_name ?? ""), input: JSON.stringify(x.tool_input ?? {}).slice(0, 300) })) : [];
  const isError = d.is_error === true || (typeof d.subtype === "string" && d.subtype !== "success");
  return {
    ok: !isError,
    result: typeof d.result === "string" ? d.result : "",
    structured: d.structured_output ?? null,
    costUsd: typeof d.total_cost_usd === "number" ? d.total_cost_usd : 0,
    inputTokens: (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
    outputTokens: usage.output_tokens ?? 0,
    turns: typeof d.num_turns === "number" ? d.num_turns : 0,
    denials,
    error: isError ? `Claude Code ended with ${String(d.subtype ?? "an error")}.` : null,
    model,
  };
}

export async function runClaude(c: ClaudeCall, deps: { bin?: string | null; run?: RunProcess; env?: Record<string, string | undefined> } = {}): Promise<ClaudeResult> {
  const bin = deps.bin === undefined ? resolveClaudeBinary(deps.env) : deps.bin;
  if (!bin) {
    return { ok: false, result: "", structured: null, costUsd: 0, inputTokens: 0, outputTokens: 0, turns: 0, denials: [], timedOut: false, aborted: false, model: c.model,
      error: "Claude Code CLI not found. Install Claude Code or set PROREZ_CLAUDE_BIN." };
  }
  const run = deps.run ?? runProcess;
  const r = await run(bin, buildClaudeArgs(c), { cwd: c.cwd, env: sanitizedEnv(deps.env), timeoutMs: c.timeoutMs, signal: c.signal, input: "", onSpawn: c.onSpawn, maxOutput: 2_000_000 });
  const parsed = parseClaudeOutput(r.stdout, c.model);
  if (r.timedOut) return { ...parsed, ok: false, timedOut: true, aborted: false, error: `Claude Code exceeded the ${Math.round(c.timeoutMs / 1000)} s limit and was stopped.` };
  if (r.aborted) return { ...parsed, ok: false, timedOut: false, aborted: true, error: "Cancelled." };
  if (r.code !== 0 && parsed.ok) return { ...parsed, ok: false, timedOut: false, aborted: false, error: `Claude Code exited with code ${r.code}: ${r.stderr.slice(-300)}` };
  return { ...parsed, timedOut: false, aborted: false };
}
