/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS script run with plain node */
/** READ-ONLY on production (BEGIN READ ONLY); writes only to the local scratch DB prorez_affirm. Copies the owner's résumé record with ids preserved. */
const fs = require("fs"), path = require("path"), pg = require("pg");
const env = {}; for (const l of fs.readFileSync(path.join(__dirname, "..", ".env.supabase.local"), "utf8").split(/\r?\n/)) { const m = /^(DATABASE_URL)\s*=\s*"?([^"]*)"?\s*$/.exec(l); if (m) env[m[1]] = m[2]; }
const u = new URL(env.DATABASE_URL); for (const p of ["sslrootcert", "sslmode"]) u.searchParams.delete(p);
const LOCAL = "postgresql://prorez@127.0.0.1:5433/prorez_affirm";
const CA = process.env.PROREZ_PG_CA || "D:/Side Projects/ProRez/prod-ca-2021.crt";
(async () => {
  const prod = new pg.Client({ connectionString: u.toString(), ssl: { rejectUnauthorized: true, ca: fs.readFileSync(CA, "utf8") } });
  const loc = new pg.Client({ connectionString: LOCAL });
  await prod.connect(); await loc.connect(); await prod.query("BEGIN READ ONLY");
  const owner = (await prod.query("select user_id from master_resumes limit 1")).rows[0].user_id;
  const q = async (s, p) => (await prod.query(s, p)).rows;
  const tables = [
    ["app_users", "select * from app_users where id=$1", [owner]],
    ["skills", "select * from skills where id in (select skill_id from user_skills where user_id=$1)", [owner]],
    ["master_resumes", "select * from master_resumes where user_id=$1", [owner]],
    ["experiences", "select * from experiences where user_id=$1", [owner]],
    ["resume_accomplishments", "select * from resume_accomplishments where user_id=$1", [owner]],
    ["user_skills", "select * from user_skills where user_id=$1", [owner]],
  ];
  await loc.query("BEGIN");
  await loc.query("delete from app_users");
  await loc.query("delete from skills");
  for (const [t, sql, params] of tables) {
    const rows = await q(sql, params);
    const cols = (await loc.query("select column_name, data_type from information_schema.columns where table_schema='public' and table_name=$1", [t])).rows;
    const json = new Set(cols.filter((c) => c.data_type === "jsonb" || c.data_type === "json").map((c) => c.column_name)); const have = new Set(cols.map((c) => c.column_name));
    for (const r of rows) {
      const keys = Object.keys(r).filter((k) => have.has(k));
      const vals = keys.map((k) => (json.has(k) && r[k] !== null ? JSON.stringify(r[k]) : r[k]));
      await loc.query(`insert into ${t} (${keys.map((k) => `"${k}"`).join(",")}) values (${keys.map((_, i) => `$${i + 1}`).join(",")})`, vals);
    }
    console.log(t, rows.length);
  }
  await loc.query("COMMIT"); await prod.query("ROLLBACK"); await prod.end(); await loc.end();
  console.log("owner", owner);
})().catch((e) => { console.log("ERR", String(e.message).replace(/postgres\S+/g, "<r>")); process.exit(1); });
