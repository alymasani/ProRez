/**
 * READ-ONLY production role probe (docs/m16/DB_ROLES_AND_RLS.md). Reports the effective role, its attributes and memberships, server
 * version, and ownership / RLS state of public tables. Catalog SELECTs only, inside BEGIN READ ONLY, always rolled back.
 * Requires the Supabase CA certificate; TLS is always verified. Credentials and the project ref are never printed.
 */
// READ-ONLY production role probe. Verified TLS only (no fallback). Catalog SELECTs inside BEGIN READ ONLY; always ROLLBACK.
/* eslint-disable @typescript-eslint/no-require-imports -- standalone CommonJS script run with plain node */
const fs = require("fs"); const path = require("path"); const pg = require("pg");
const envFile = path.join(__dirname, "..", "..", ".env.supabase.local");
const env = {}; for (const l of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) { const m = /^(DATABASE_URL|DIRECT_URL)\s*=\s*"?([^"]*)"?\s*$/.exec(l); if (m) env[m[1]] = m[2]; }
const caPath = process.argv[2] || process.env.PROREZ_PG_CA;
if (!caPath) { console.error("Usage: node scripts/db/prod-role-probe.cjs <path-to-supabase-ca.crt>  (or set PROREZ_PG_CA). Verified TLS is required; there is no unverified fallback."); process.exit(2); }
const ca = fs.readFileSync(caPath, "utf8");
const Q = {
  role: "SELECT current_user AS current_user, session_user AS session_user, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin, rolinherit FROM pg_roles WHERE rolname = current_user",
  members: "SELECT r.rolname AS member_of FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = current_user) ORDER BY 1",
  version: "SELECT current_setting('server_version') AS server_version",
  m16: "SELECT relname, relrowsecurity, relforcerowsecurity, pg_get_userbyid(relowner) AS owner FROM pg_class WHERE relname IN ('repositories','contributions') AND relkind = 'r'",
  owners: "SELECT pg_get_userbyid(c.relowner) AS owner, c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced, count(*)::int AS tables FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' GROUP BY 1,2,3 ORDER BY 1,2,3",
  policies: "SELECT count(*)::int AS public_policies FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'",
};
(async () => {
  for (const k of ["DATABASE_URL", "DIRECT_URL"]) {
    const u = new URL(env[k]); const clean = new URL(env[k]); for (const p of ["sslrootcert", "sslmode", "sslcert", "sslkey"]) clean.searchParams.delete(p);
    const c = new pg.Client({ connectionString: clean.toString(), ssl: { rejectUnauthorized: true, ...(ca ? { ca } : {}) }, connectionTimeoutMillis: 15000 });
    console.log(`${k}: login ${decodeURIComponent(u.username).replace(/\.[a-z0-9]{20}$/, ".<ref>")} @ <pooler>:${u.port}/${u.pathname.slice(1)}  TLS=verified against the supplied CA`);
    try {
      await c.connect(); await c.query("BEGIN READ ONLY");
      for (const [n, q] of Object.entries(Q)) console.log(`  ${n}:`, JSON.stringify((await c.query(q)).rows));
      await c.query("ROLLBACK");
    } catch (e) { console.log("  NOT RUN:", String(e.message).replace(/postgres(ql)?:\/\/\S+/g, "<redacted>").slice(0, 160)); }
    finally { await c.end().catch(() => {}); }
  }
})();
