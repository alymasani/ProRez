/**
 * Production evidence backfill (M17 rollout): make the owner's production evidence equal to the VALIDATED inventory, the
 * local `prorez_studio_acc` database the live Studio acceptance ran on (a copy of production made with ids preserved,
 * plus the owner's enrichment and the reconciled static-fire wording).
 *
 *   plan                       READ-ONLY on production: diff → manifest (private, git-ignored) + approval hash
 *   clone                      local `prorez_prodclone`: migrated schema + the owner's production rows (read-only copy)
 *   apply  --target clone      dry run of the exact production write on the clone (PROREZ_EVIDENCE_APPROVED=<hash>)
 *   revert --target clone      inverse of the last apply on the clone (rollback rehearsal)
 *   verify --target clone      projection check: the clone's Studio evidence vs the validated source's
 *   apply  --target production NOT AUTHORIZED YET: also needs PROREZ_EVIDENCE_PRODUCTION=apply
 *
 * Rules: one transaction; inserts are id-preserving and conflict-free (a re-run is a no-op); every update is guarded by
 * the value the plan saw (a row changed since the plan aborts the whole transaction: newer owner edits are never
 * overwritten); target-only rows are never deleted; documents, applications and reviews are fingerprinted before and
 * after inside the transaction and must not change.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

const OWNER = "00000000-0000-0000-0000-000000000001";
const LOCAL = "postgresql://prorez@127.0.0.1:5433";
const SOURCE_URL = `${LOCAL}/prorez_studio_acc`;
const CLONE_DB = "prorez_prodclone";
const CA = process.env.PROREZ_PG_CA || "D:/Side Projects/ProRez/prod-ca-2021.crt";
const OUT = "docs/m16/m16j/private/production-evidence";
const mode = process.argv[2];
const target = process.argv.includes("--target") ? process.argv[process.argv.indexOf("--target") + 1] : "production";

/** Evidence tables in foreign-key order (inserts in this order, reverts in reverse). */
const TABLES: { t: string; pk: string[] }[] = [
  { t: "master_resumes", pk: ["user_id"] },
  { t: "user_skills", pk: ["user_id", "skill_id"] },
  { t: "experiences", pk: ["id"] },
  { t: "resume_accomplishments", pk: ["id"] },
  { t: "contributions", pk: ["id"] },
  { t: "evidence_claims", pk: ["id"] },
  { t: "evidence_metrics", pk: ["id"] },
  { t: "evidence_events", pk: ["id"] },
  { t: "contribution_skills", pk: ["contribution_id", "skill_id"] },
];
/** Never written; fingerprinted before and after an apply (documents, approvals, exports, reviews). */
const PROTECTED = ["resume_artifacts", "cover_letter_artifacts", "career_documents", "applications", "document_checks", "workflow_runs", "skill_evidence", "notification_preferences"];
const IGNORE = new Set(["updated_at"]);

/**
 * Production wording that differs from the validated copy ONLY where the copy says "scratch copy": the reconciled
 * static-fire record is the same text, provenance notes state where it was applied. Listed in the manifest.
 */
const PRODUCTION_OVERRIDES: { table: string; id: string; column: string; from: string; to: string }[] = [
  { table: "resume_accomplishments", id: "71f5e16f-dedd-4fb4-9e54-3b1f9d02dcde", column: "note", from: "(acceptance scratch copy only; production unchanged pending the owner)", to: "(owner-agreed conservative wording; applied to production by the M17 evidence backfill)" },
  { table: "contributions", id: "e47f4801-4a2c-468a-94dd-e6d682c62049", column: "ownership_basis", from: " (scratch copy)", to: "" },
];

type Row = Record<string, unknown>;
type Op = { table: string; kind: "insert"; key: string; row: Row } | { table: string; kind: "update"; key: string; before: Row; after: Row };
interface Plan { owner: string; ops: Op[]; targetOnly: { table: string; key: string }[]; counts: Record<string, { target: number; source: number }>; overrides: typeof PRODUCTION_OVERRIDES; checks: string[] }

function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v as Row).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Row)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
}
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const keyOf = (pk: string[], r: Row) => pk.map((c) => String(r[c])).join("|");

function prodUrl(): string {
  const env = readFileSync(".env.supabase.local", "utf8");
  const pick = (k: string) => new RegExp(`^${k}\\s*=\\s*"?([^"\\r\\n]*)"?`, "m").exec(env)?.[1];
  const u = new URL(pick("DIRECT_URL") || pick("DATABASE_URL")!);
  for (const p of ["sslrootcert", "sslmode"]) u.searchParams.delete(p);
  return u.toString();
}
async function connect(which: "source" | "production" | "clone" | "admin"): Promise<pg.Client> {
  const c = which === "production"
    ? new pg.Client({ connectionString: prodUrl(), ssl: { rejectUnauthorized: true, ca: readFileSync(CA, "utf8") } })
    : new pg.Client({ connectionString: which === "source" ? SOURCE_URL : which === "clone" ? `${LOCAL}/${CLONE_DB}` : `${LOCAL}/postgres` });
  await c.connect();
  await c.query("SET TIME ZONE 'UTC'");
  return c;
}
const redact = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/postgres(ql)?:\/\/\S+/g, "<url>");

async function rows(c: pg.Client, t: string, owner: string): Promise<Row[]> {
  return (await c.query(`select to_jsonb(x) j from ${t} x where user_id = $1`, [owner])).rows.map((r) => r.j as Row);
}
const strip = (r: Row) => Object.fromEntries(Object.entries(r).filter(([k]) => !IGNORE.has(k)));

/** The validated source with the production provenance wording applied (refuses if the source no longer matches). */
async function sourceState(s: pg.Client): Promise<Map<string, Row[]>> {
  const out = new Map<string, Row[]>();
  for (const { t } of TABLES) out.set(t, await rows(s, t, OWNER));
  for (const o of PRODUCTION_OVERRIDES) {
    const r = out.get(o.table)!.find((x) => x.id === o.id);
    if (!r || typeof r[o.column] !== "string" || !(r[o.column] as string).includes(o.from)) throw new Error(`validated source changed: ${o.table}.${o.column} of ${o.id} no longer contains the expected wording`);
    r[o.column] = (r[o.column] as string).replace(o.from, o.to);
  }
  return out;
}

async function plan(tc: pg.Client, s: pg.Client): Promise<Plan> {
  const owner = (await tc.query("select user_id from master_resumes limit 1")).rows[0]?.user_id;
  if (owner !== OWNER) throw new Error(`target owner ${owner} is not the expected owner`);
  const src = await sourceState(s);
  const ops: Op[] = [], targetOnly: Plan["targetOnly"] = [], counts: Plan["counts"] = {};
  for (const { t, pk } of TABLES) {
    const T = new Map((await rows(tc, t, OWNER)).map((r) => [keyOf(pk, r), r]));
    const S = src.get(t)!;
    counts[t] = { target: T.size, source: S.length };
    for (const r of S) {
      const k = keyOf(pk, r), o = T.get(k);
      if (!o) { ops.push({ table: t, kind: "insert", key: k, row: r }); continue; }
      const cols = Object.keys(strip(r)).filter((c) => canon(r[c]) !== canon(o[c]));
      if (cols.length) ops.push({ table: t, kind: "update", key: k, before: Object.fromEntries(cols.map((c) => [c, o[c]])), after: Object.fromEntries(cols.map((c) => [c, r[c]])) });
    }
    const sk = new Set(S.map((r) => keyOf(pk, r)));
    for (const k of T.keys()) if (!sk.has(k)) targetOnly.push({ table: t, key: k });
  }
  // Skills referenced by new links must exist in the target catalogue (global table, never written here).
  const need = [...new Set(ops.filter((o) => o.kind === "insert" && (o.table === "contribution_skills" || o.table === "user_skills")).map((o) => String((o as { row: Row }).row.skill_id)))];
  const have = new Set((await tc.query("select id from skills where id = any($1)", [need])).rows.map((r) => r.id));
  const checks = need.filter((x) => !have.has(x)).map((x) => `MISSING skill in target catalogue: ${x}`);
  return { owner, ops, targetOnly, counts, overrides: PRODUCTION_OVERRIDES, checks };
}
const planHash = (p: Plan) => sha(canon({ owner: p.owner, ops: p.ops, targetOnly: p.targetOnly, overrides: p.overrides })).slice(0, 16);

async function fingerprint(c: pg.Client): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const t of PROTECTED) {
    // Existence first: a failed query would abort the surrounding transaction.
    const exists = (await c.query("select 1 from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = 'user_id'", [t])).rowCount;
    if (!exists) { out[t] = "absent"; continue; }
    const r = await rows(c, t, OWNER);
    out[t] = `${r.length}:${sha(canon(r.map((x) => canon(x)).sort())).slice(0, 16)}`;
  }
  return out;
}

function summarize(p: Plan) {
  const by: Record<string, Record<string, number>> = {};
  for (const o of p.ops) (by[o.table] ??= { insert: 0, update: 0 })[o.kind]++;
  const updatedCols: Record<string, Record<string, number>> = {};
  for (const o of p.ops) if (o.kind === "update") for (const c of Object.keys(o.after)) (updatedCols[o.table] ??= {})[c] = ((updatedCols[o.table] ??= {})[c] ?? 0) + 1;
  return { operations: p.ops.length, byTable: by, updatedColumns: updatedCols, targetOnly: p.targetOnly.length, counts: p.counts, checks: p.checks };
}

async function applyOps(c: pg.Client, ops: Op[], dir: "forward" | "reverse") {
  const order = TABLES.map((x) => x.t);
  const pkOf = (t: string) => TABLES.find((x) => x.t === t)!.pk;
  const where = (t: string, key: string, from = 1) => { const pk = pkOf(t); const v = key.split("|"); return { sql: pk.map((c, i) => `${c} = $${i + from}`).join(" and "), vals: v }; };
  const hasUpdatedAt = async (t: string) => (await c.query("select 1 from information_schema.columns where table_schema='public' and table_name=$1 and column_name='updated_at'", [t])).rowCount! > 0;
  const sorted = [...ops].sort((a, b) => (order.indexOf(a.table) - order.indexOf(b.table)) * (dir === "forward" ? 1 : -1));
  for (const o of sorted) {
    const w = where(o.table, o.key);
    const cur = (await c.query(`select to_jsonb(x) j from ${o.table} x where ${w.sql} for update`, w.vals)).rows[0]?.j as Row | undefined;
    if (o.kind === "insert") {
      if (dir === "forward") {
        if (cur) { if (canon(strip(cur)) !== canon(strip(o.row))) throw new Error(`${o.table} ${o.key} exists with different content`); continue; }
        await c.query(`insert into ${o.table} select * from jsonb_populate_record(null::${o.table}, $1::jsonb)`, [JSON.stringify(o.row)]);
      } else {
        if (!cur) continue;
        if (canon(strip(cur)) !== canon(strip(o.row))) throw new Error(`${o.table} ${o.key} changed since it was inserted: not removed`);
        await c.query(`delete from ${o.table} where ${w.sql}`, w.vals);
      }
    } else {
      const [expect, next] = dir === "forward" ? [o.before, o.after] : [o.after, o.before];
      if (!cur) throw new Error(`${o.table} ${o.key} disappeared`);
      const cols = Object.keys(next);
      const now = Object.fromEntries(cols.map((k) => [k, cur[k]]));
      if (canon(now) === canon(next)) continue; // already applied
      if (canon(now) !== canon(expect)) throw new Error(`${o.table} ${o.key} changed since the plan (${cols.join(", ")}): aborting, nothing written`);
      const set = cols.map((k) => `"${k}" = r."${k}"`).join(", ") + ((await hasUpdatedAt(o.table)) ? ", updated_at = now()" : "");
      const w2 = where(o.table, o.key, 2);
      await c.query(`update ${o.table} x set ${set} from jsonb_populate_record(null::${o.table}, $1::jsonb) r where ${w2.sql.replace(/(\w+) =/g, "x.$1 =")}`, [JSON.stringify({ ...cur, ...next }), ...w2.vals]);
    }
  }
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const s = await connect("source");
  if (mode === "plan") {
    const tc = await connect(target === "clone" ? "clone" : "production");
    if (target !== "clone") await tc.query("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY");
    await tc.query("BEGIN READ ONLY");
    const p = await plan(tc, s);
    const fp = await fingerprint(tc);
    await tc.query("ROLLBACK"); await tc.end();
    const hash = planHash(p);
    writeFileSync(path.join(OUT, `manifest-${target}.json`), JSON.stringify({ hash, target, createdAt: new Date().toISOString(), protectedFingerprint: fp, ...p }, null, 1));
    console.log(JSON.stringify({ target, approvalHash: hash, ...summarize(p), protectedFingerprint: fp }, null, 1));
  } else if (mode === "clone") {
    const admin = await connect("admin");
    await admin.query(`drop database if exists ${CLONE_DB}`);
    await admin.query(`create database ${CLONE_DB}`);
    await admin.end();
    execFileSync(process.execPath, ["node_modules/prisma/build/index.js", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: `${LOCAL}/${CLONE_DB}`, DIRECT_URL: `${LOCAL}/${CLONE_DB}` }, stdio: "pipe" });
    const prod = await connect("production");
    await prod.query("SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY");
    await prod.query("BEGIN READ ONLY");
    const cl = await connect("clone");
    await cl.query("BEGIN");
    const copy = async (t: string, sql: string, params: unknown[]) => {
      const rs = (await prod.query(sql, params)).rows.map((r) => r.j);
      for (const r of rs) await cl.query(`insert into ${t} select * from jsonb_populate_record(null::${t}, $1::jsonb)`, [JSON.stringify(r)]);
      return rs.length;
    };
    const n: Record<string, number> = {};
    await cl.query("delete from app_users"); await cl.query("delete from skills"); // migration seed rows: replaced by production's
    n.app_users = await copy("app_users", "select to_jsonb(x) j from app_users x where id = $1", [OWNER]);
    n.skills = await copy("skills", "select to_jsonb(x) j from skills x", []);
    for (const { t } of TABLES) n[t] = await copy(t, `select to_jsonb(x) j from ${t} x where user_id = $1`, [OWNER]);
    await cl.query("COMMIT"); await prod.query("ROLLBACK"); await prod.end(); await cl.end();
    console.log(JSON.stringify({ clone: CLONE_DB, copied: n }));
  } else if (mode === "apply" || mode === "revert") {
    if (target === "production" && process.env.PROREZ_EVIDENCE_PRODUCTION !== "apply") throw new Error("REFUSED: production writes are not authorized (PROREZ_EVIDENCE_PRODUCTION=apply plus the approval hash).");
    const tc = await connect(target === "clone" ? "clone" : "production");
    const t0 = Date.now();
    await tc.query("BEGIN");
    await tc.query("SET LOCAL lock_timeout = '5s'"); await tc.query("SET LOCAL statement_timeout = '60s'");
    const before = await fingerprint(tc);
    let ops: Op[];
    if (mode === "apply") {
      const p = await plan(tc, s);
      const hash = planHash(p);
      if (p.checks.length) throw new Error(`REFUSED: ${p.checks.join("; ")}`);
      if (!p.ops.length) { await tc.query("ROLLBACK"); console.log(JSON.stringify({ target, result: "nothing to do (already applied)", operations: 0 })); return; }
      if (process.env.PROREZ_EVIDENCE_APPROVED !== hash) throw new Error(`REFUSED: plan hash is ${hash}; set PROREZ_EVIDENCE_APPROVED to the approved hash`);
      ops = p.ops;
      writeFileSync(path.join(OUT, `applied-${target}.json`), JSON.stringify({ hash, ops }, null, 1));
      await applyOps(tc, ops, "forward");
      const again = await plan(tc, s);
      if (again.ops.length) throw new Error(`post-check: ${again.ops.length} operations still pending`);
    } else {
      ops = (JSON.parse(readFileSync(path.join(OUT, `applied-${target}.json`), "utf8")) as { ops: Op[] }).ops;
      await applyOps(tc, ops, "reverse");
    }
    const after = await fingerprint(tc);
    if (canon(before) !== canon(after)) throw new Error(`protected tables changed: ${canon(before)} → ${canon(after)}`);
    await tc.query("COMMIT");
    const counts: Record<string, number> = {};
    for (const { t } of TABLES) counts[t] = (await rows(tc, t, OWNER)).length;
    await tc.end();
    console.log(JSON.stringify({ target, mode, operations: ops.length, ms: Date.now() - t0, protectedUnchanged: true, counts }));
  } else if (mode === "verify") {
    // The Studio evidence (structured, expanded) of the clone vs the validated source, field by field.
    process.env.PROREZ_INTEL_EVIDENCE = "structured"; process.env.PROREZ_INTEL_ELIGIBILITY = "expanded";
    const { PrismaPg } = await import("@prisma/adapter-pg");
    const { PrismaClient } = await import("../lib/generated/prisma/client");
    const { loadEvidence } = await import("../lib/studio/master");
    const { loadProfileRows } = await import("../lib/profile/load");
    const { applyProjection, projectStructured } = await import("../lib/profile/projection");
    const ev = async (url: string) => {
      const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
      try { const B = await loadEvidence(db, OWNER); const p = projectStructured(await loadProfileRows(db, OWNER)); return p.items.length ? applyProjection(B, p) : B; } finally { await db.$disconnect(); }
    };
    const [a, b] = [await ev(SOURCE_URL), await ev(`${LOCAL}/${CLONE_DB}`)];
    const diffs: string[] = [];
    const walk = (x: unknown, y: unknown, at: string) => {
      if (canon(x) === canon(y)) return;
      if (x && y && typeof x === "object" && typeof y === "object") { for (const k of new Set([...Object.keys(x as Row), ...Object.keys(y as Row)])) walk((x as Row)[k], (y as Row)[k], `${at}.${k}`); return; }
      diffs.push(`${at}: ${JSON.stringify(x)?.slice(0, 80)} → ${JSON.stringify(y)?.slice(0, 80)}`);
    };
    walk({ ...a, hash: null }, { ...b, hash: null }, "evidence");
    console.log(JSON.stringify({ sourceHash: a.hash, cloneHash: b.hash, accomplishments: [a, b].map((e) => e.experiences.reduce((n, x) => n + x.accomplishments.length, 0)), differences: diffs }, null, 1));
  } else {
    console.log("usage: plan|clone|apply|revert|verify [--target production|clone]");
  }
  await s.end();
}
main().then(() => process.exit(0), (e) => { console.error("ERROR", redact(e)); process.exit(1); });
