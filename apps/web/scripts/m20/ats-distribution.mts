/**
 * M20 A2: ATS provider distribution from the ProRez job database. READ ONLY (the whole query runs in a
 * READ ONLY transaction) and aggregate only: counts per provider, no job text, no candidate data.
 * Usage (from apps/web): node --env-file=.env.supabase.local node_modules/tsx/dist/cli.mjs scripts/m20/ats-distribution.mts
 */
import pg from "pg";

const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL missing");
const client = new pg.Client({ connectionString: url });
await client.connect();
await client.query("BEGIN TRANSACTION READ ONLY");
// Primary provider per job = provider of its active observation, preferring an ATS-identified one.
const base = `
  WITH prov AS (
    SELECT DISTINCT ON (o.job_id) o.job_id, COALESCE(o.ats_provider::text, s.provider::text, 'unknown') AS provider
    FROM source_observations o LEFT JOIN employer_boards s ON s.id = o.board_id
    ORDER BY o.job_id, (o.ats_provider IS NULL), (o.closed_at IS NOT NULL), o.id
  )`;
const q = async (label: string, sql: string) => {
  try {
    const r = await client.query(`${base} ${sql}`);
    console.log(`\n## ${label}`);
    for (const row of r.rows) console.log(`${String(row.provider).padEnd(16)} ${row.n}${row.employers != null ? `  (employers ${row.employers})` : ""}`);
  } catch (e) { console.log(`\n## ${label}: FAILED ${(e as Error).message}`); }
};
await q("All jobs", `SELECT p.provider, count(*) n, count(DISTINCT j.company) employers FROM job_postings j JOIN prov p ON p.job_id=j.id WHERE NOT j.is_demo GROUP BY 1 ORDER BY 2 DESC`);
await q("Active jobs (an open observation, not expired/dismissed)", `SELECT p.provider, count(*) n, count(DISTINCT j.company) employers FROM job_postings j JOIN prov p ON p.job_id=j.id WHERE NOT j.is_demo AND j.discovery_status IN ('discovered','saved') AND EXISTS (SELECT 1 FROM source_observations o WHERE o.job_id=j.id AND o.closed_at IS NULL) GROUP BY 1 ORDER BY 2 DESC`);
await q("Active relevant (recommendation not 'not_relevant')", `SELECT p.provider, count(*) n, count(DISTINCT j.company) employers FROM job_postings j JOIN prov p ON p.job_id=j.id JOIN job_recommendations r ON r.job_id=j.id WHERE NOT j.is_demo AND r.category <> 'not_relevant' AND j.discovery_status IN ('discovered','saved') AND EXISTS (SELECT 1 FROM source_observations o WHERE o.job_id=j.id AND o.closed_at IS NULL) GROUP BY 1 ORDER BY 2 DESC`);
await q("Recommended (best/transferable), any state", `SELECT p.provider, count(*) n, count(DISTINCT j.company) employers FROM job_postings j JOIN prov p ON p.job_id=j.id JOIN job_recommendations r ON r.job_id=j.id WHERE NOT j.is_demo AND r.category IN ('best','transferable') GROUP BY 1 ORDER BY 2 DESC`);
await q("Saved jobs", `SELECT p.provider, count(*) n, count(DISTINCT j.company) employers FROM job_postings j JOIN prov p ON p.job_id=j.id WHERE j.discovery_status='saved' GROUP BY 1 ORDER BY 2 DESC`);
await q("Applications (workspaces)", `SELECT p.provider, count(*) n FROM applications a JOIN prov p ON p.job_id=a.job_id GROUP BY 1 ORDER BY 2 DESC`);
await q("Applications submitted", `SELECT p.provider, count(*) n FROM applications a JOIN prov p ON p.job_id=a.job_id WHERE a.submission_status <> 'not_submitted' GROUP BY 1 ORDER BY 2 DESC`);
await q("Quick Apply packages", `SELECT p.provider, count(*) n FROM application_packages a JOIN prov p ON p.job_id=a.job_id GROUP BY 1 ORDER BY 2 DESC`);
await client.query("ROLLBACK");
await client.end();
// Jobs without an ATS-identified observation: classify the posting host by known ATS patterns (aggregate only).
{
  const c2 = new pg.Client({ connectionString: url });
  await c2.connect();
  await c2.query("BEGIN TRANSACTION READ ONLY");
  const r = await c2.query(`${base}
    SELECT CASE
      WHEN host LIKE '%myworkdayjobs.com' OR host LIKE '%workday%' THEN 'workday(host)'
      WHEN host LIKE '%greenhouse.io' THEN 'greenhouse(host)'
      WHEN host LIKE '%lever.co' THEN 'lever(host)'
      WHEN host LIKE '%ashbyhq.com' THEN 'ashby(host)'
      WHEN host LIKE '%smartrecruiters.com' THEN 'smartrecruiters(host)'
      WHEN host LIKE '%icims.com' THEN 'icims(host)'
      WHEN host LIKE '%taleo.net' OR host LIKE '%oraclecloud.com' THEN 'taleo/oracle(host)'
      WHEN host LIKE '%successfactors%' THEN 'successfactors(host)'
      WHEN host LIKE '%linkedin.com' THEN 'linkedin(host)'
      WHEN host IS NULL THEN 'no url'
      ELSE 'company site / other' END AS provider,
      count(*) n, sum(CASE WHEN has_app THEN 1 ELSE 0 END) apps, sum(CASE WHEN demo THEN 1 ELSE 0 END) demo
    FROM (SELECT j.id, substring(COALESCE(a.application_url, j.posting_url) from '^https?://([^/:?#]+)') AS host, a.id IS NOT NULL AS has_app, j.is_demo AS demo
          FROM job_postings j JOIN prov p ON p.job_id=j.id LEFT JOIN applications a ON a.job_id=j.id WHERE p.provider='unknown') t
    GROUP BY 1 ORDER BY 2 DESC`);
  console.log("\n## Jobs with no ATS observation, by application/posting host class");
  for (const row of r.rows) console.log(`${String(row.provider).padEnd(24)} ${row.n} (applications ${row.apps}, demo ${row.demo})`);
  await c2.query("ROLLBACK"); await c2.end();
}
