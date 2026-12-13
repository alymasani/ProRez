/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS script run with plain node */
/** READ-ONLY on production. Exports the Affirm job row and the stored arm-A artifact + run usage to the git-ignored private folder. */
const fs=require("fs"),path=require("path"),pg=require("pg");
const env={};for(const l of fs.readFileSync(path.join(__dirname,"..",".env.supabase.local"),"utf8").split(/\r?\n/)){const m=/^(DATABASE_URL)\s*=\s*"?([^"]*)"?\s*$/.exec(l);if(m)env[m[1]]=m[2];}
const u=new URL(env.DATABASE_URL);for(const p of ["sslrootcert","sslmode"])u.searchParams.delete(p);
const OUT=path.join(__dirname,"..","docs","m16","m16j","private","affirm");fs.mkdirSync(OUT,{recursive:true});
(async()=>{const c=new pg.Client({connectionString:u.toString(),ssl:{rejectUnauthorized:true,ca:fs.readFileSync(process.env.PROREZ_PG_CA||"D:/Side Projects/ProRez/prod-ca-2021.crt","utf8")}});await c.connect();await c.query("BEGIN READ ONLY");
const j=(await c.query("select * from job_postings where id='job-cdcfa74f-684f-43d3-8fdb-2609d8c5f1c9'")).rows[0];
j.locations=(await c.query("select city,province,arrangement from job_locations where job_id=$1",[j.id])).rows;
fs.writeFileSync(path.join(OUT,"job.json"),JSON.stringify(j,null,1));
const a=(await c.query("select id,content,created_at from resume_artifacts where id like 'res-cd9eb175%'")).rows[0];
fs.writeFileSync(path.join(OUT,"arm-A-content.json"),JSON.stringify(a.content,null,1));
const w=(await c.query("select task,started_at,finished_at,result from workflow_runs where application_id=(select application_id from resume_artifacts where id=$1) order by started_at",[a.id])).rows;
fs.writeFileSync(path.join(OUT,"arm-A-runs.json"),JSON.stringify(w,null,1));
await c.query("ROLLBACK");await c.end();console.log("ok",a.id,j.company,j.title,j.locations.length);})().catch(e=>console.log("ERR",String(e.message).replace(/postgres\S+/g,"<r>")));
