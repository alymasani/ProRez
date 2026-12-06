// Starts the web app against the LOCAL pilot database only, with only the GitHub read token from .env.supabase.local.
//   node scripts/m16-pilot-web.mjs   (then open http://127.0.0.1:3300/resumes/master/repositories)
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { parse } from "dotenv";
const url = process.env.PILOT_DATABASE_URL ?? "";
if (!/^postgres(ql)?:\/\/[^@]*@(127\.0\.0\.1|localhost):\d+\/[^/]*pilot/.test(url)) { console.error("REFUSED: PILOT_DATABASE_URL must be a local database whose name contains 'pilot'."); process.exit(3); }
const tokens = Object.fromEntries(Object.entries(parse(readFileSync(".env.supabase.local", "utf8"))).filter(([k]) => /^PROREZ_GITHUB_[A-Z0-9_]+_TOKEN$/.test(k)));
const env = { ...process.env, ...tokens, DATABASE_URL: url, DIRECT_URL: url, PROREZ_DATA_SOURCE: "database", PROREZ_AUTH_MODE: "local", PROREZ_LOCAL_MUTATIONS: "enabled", PROREZ_STORAGE_BACKEND: "local", PROREZ_REPO_AI_ENABLED: "false", PROREZ_REPO_SYNC_ENABLED: "false" };
delete env.OPENAI_API_KEY;
spawn(process.execPath, ["node_modules/next/dist/bin/next", "dev", "-H", "127.0.0.1", "-p", "3300"], { env, stdio: "inherit" });
