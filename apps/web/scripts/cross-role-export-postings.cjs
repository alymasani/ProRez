/* eslint-disable @typescript-eslint/no-require-imports */
/** READ-ONLY on production: exports two postings (same shape as affirm/job.json) to the git-ignored private folder. */
const fs = require("fs"), path = require("path"), pg = require("pg");
const env = {};
for (const l of fs.readFileSync(path.join(__dirname, "..", ".env.supabase.local"), "utf8").split(/\r?\n/)) { const m = /^(DATABASE_URL)\s*=\s*"?([^"]*)"?\s*$/.exec(l); if (m) env[m[1]] = m[2]; }
const u = new URL(env.DATABASE_URL); for (const p of ["sslrootcert", "sslmode"]) u.searchParams.delete(p);
const OUT = path.join(__dirname, "..", "docs", "m16", "m16j", "private", "affirm", "postings"); fs.mkdirSync(OUT, { recursive: true });
const PICK = { embedded: "job-29c9d070-90d4-482b-8c43-f7fa0f4f4c18", mldata: "job-7b749c76-f04a-4e0b-bd01-5cc01568e5b1" };
(async () => {
  const c = new pg.Client({ connectionString: u.toString(), ssl: { rejectUnauthorized: true, ca: fs.readFileSync("D:/Side Projects/ProRez/prod-ca-2021.crt", "utf8") } });
  await c.connect(); await c.query("BEGIN READ ONLY");
  for (const [k, id] of Object.entries(PICK)) {
    const j = (await c.query("select * from job_postings where id = $1", [id])).rows[0];
    j.locations = (await c.query("select city, province, arrangement from job_locations where job_id = $1", [id])).rows;
    fs.writeFileSync(path.join(OUT, `${k}.json`), JSON.stringify(j, null, 1));
    console.log(k, j.company, "|", j.title, "| desc", (j.description || "").length, "| quals", j.qualifications.length, "| resp", j.responsibilities.length);
  }
  await c.query("ROLLBACK"); await c.end();
})().catch((e) => console.log("ERR", String(e.message).replace(/postgres\S+/g, "<r>")));
