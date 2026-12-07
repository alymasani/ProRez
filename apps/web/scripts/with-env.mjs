#!/usr/bin/env node
/**
 * Runs a command with variables from an env file (cloud stack: `npm run web:cloud`).
 * Needed because `next dev` forwards Node's execArgv to its server through
 * NODE_OPTIONS, where `--env-file` is rejected. Values already in the
 * environment win (same rule as dotenv). Fails closed when the database URLs
 * are missing, so the cloud app never falls back to the local database.
 *
 *   node scripts/with-env.mjs .env.supabase.local -- next dev -H 127.0.0.1
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "dotenv";

const [file, sep, command, ...args] = process.argv.slice(2);
if (!file || sep !== "--" || !command) {
  console.error("Usage: node scripts/with-env.mjs <env-file> -- <command> [args...]");
  process.exit(2);
}
let vars;
try {
  vars = parse(readFileSync(file));
} catch {
  console.error(`Cannot read ${file}.`);
  process.exit(2);
}
for (const key of ["DATABASE_URL", "DIRECT_URL"]) {
  if (!vars[key]?.trim() && !process.env[key]?.trim()) {
    console.error(`${key} is empty in ${file}; refusing to start (no fallback to the local database).`);
    process.exit(2);
  }
}
// Settings that are only kept in the worker file but that the web app also needs (to show Gemini
// as available and to accept Gemini tasks). Only these keys are copied, nothing else from that file.
const SHARED_WITH_WORKER = ["GEMINI_API_KEY"];
try {
  const worker = parse(readFileSync(path.join(path.dirname(file), ".env.worker.local")));
  for (const key of SHARED_WITH_WORKER) if (worker[key]?.trim() && !vars[key]?.trim()) vars[key] = worker[key];
} catch { /* no worker file: nothing to share */ }
const env = { ...vars, ...process.env };
// The cloud file must win over the local .env that Next would otherwise load for DATABASE_URL.
for (const key of ["DATABASE_URL", "DIRECT_URL"]) if (vars[key]) env[key] = vars[key];
// Windows cannot spawn the extensionless .bin shim: run Next through node directly.
const child = command === "next"
  ? spawn(process.execPath, [path.join("node_modules", "next", "dist", "bin", "next"), ...args], { stdio: "inherit", env })
  : spawn(path.join("node_modules", ".bin", command), args, { stdio: "inherit", env });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code, signal) => process.exit(signal ? 1 : code ?? 0));
