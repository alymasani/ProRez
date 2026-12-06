/** Pilot setup via the same workflow functions the UI actions call. No model call. Requires PROREZ_PILOT_APPROVED=yes and the local pilot DB. */
import "dotenv/config";
import { readFileSync } from "node:fs";
import { PrismaPg } from "@prisma/adapter-pg";
import { parse } from "dotenv";
import { PrismaClient } from "../lib/generated/prisma/client";
import { createGithubClient } from "../lib/github/client";
import { loadGithubConnections } from "../lib/github/credentials";
import { configureRepository, linkRepository, setProviderConsent, startAnalysis, startIndexing } from "../lib/repo-ai/workflow";
import { APPROVED } from "./m16-pilot-config";

const url = process.env.PILOT_DATABASE_URL ?? "";
if (process.env.PROREZ_PILOT_APPROVED !== "yes" || !/@(127\.0\.0\.1|localhost):\d+\/[^/]*pilot/.test(url)) { console.error("REFUSED"); process.exit(3); }
const step = process.argv[2] ?? "";
const OWNER = "00000000-0000-0000-0000-000000000001";
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
(async () => {
  if (step === "link") {
    const tokens = Object.fromEntries(Object.entries(parse(readFileSync(".env.supabase.local", "utf8"))).filter(([k]) => /^PROREZ_GITHUB_[A-Z0-9_]+_TOKEN$/.test(k)));
    const conn = loadGithubConnections({ ...tokens } as never)[0]; if (!conn) throw new Error("no github connection");
    const info = await createGithubClient(conn, (u, i) => fetch(u, i)).getRepo("alymasani", "ProRez");
    const exp = await db.experience.findFirst({ where: { userId: OWNER, title: "ProRez" }, select: { id: true } }) ?? await db.experience.findFirst({ where: { userId: OWNER }, select: { id: true } });
    const l = await linkRepository(db, { userId: OWNER, connection: conn.name, info, experienceId: exp?.id ?? null }); if (!l.ok) throw new Error(l.error);
    const c = await configureRepository(db, OWNER, l.id, { branch: "main", disclosure: "allowed", subsystemMap: readFileSync("docs/m16/pilot/prorez-subsystem-map.json", "utf8") }); if (!c.ok) throw new Error(c.error);
    console.log(JSON.stringify({ repo: l.id, visibility: info.visibility, branch: info.defaultBranch, index: await startIndexing(db, OWNER, l.id) }));
  } else if (step === "analyze") {
    const r = await db.repository.findFirstOrThrow({ where: { userId: OWNER, name: "ProRez" }, select: { id: true } });
    const g = await setProviderConsent(db, OWNER, r.id, "codex", true); if (!g.ok) throw new Error(g.error);
    console.log(JSON.stringify(await startAnalysis(db, OWNER, r.id, [APPROVED.provider], { maxCalls: APPROVED.maxCalls, maxInputTokens: APPROVED.maxInputTokens, maxOutputTokens: APPROVED.maxOutputTokens, maxCostUsd: 1 }, [...APPROVED.subsystems])));
  }
  await db.$disconnect();
})().catch(async (e) => { console.error(String(e instanceof Error ? e.message : e).replace(/[A-Za-z0-9_-]{24,}/g, "<redacted>")); await db.$disconnect(); process.exit(1); });
