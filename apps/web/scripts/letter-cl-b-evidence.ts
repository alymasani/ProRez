/**
 * Cover Letter Studio CL-B: owner-confirmed evidence reconciliation (CL brief §3), on a SCRATCH copy only.
 *
 *   manifest  0 writes. Prints the exact change set (matched by current text, with expected-before values) for review.
 *             The same change set is the proposed production manifest; it is NOT applied anywhere but the scratch copy.
 *   apply     Creates local `prorez_cl_b` from `prorez_affirm` (the frozen CL-A snapshot, left untouched) if absent and
 *             applies the change set there in one transaction. Idempotent: a second run changes nothing.
 *
 * Owner statements (CL review brief, 2026-12-10), recorded as owner-confirmed with that basis:
 *   - ATCO: ONE redesign with three outcomes (execution ~2 min → 15 s; memory 2–3 GB → under 600 MB; the owner's own
 *     bug-fix turnaround ≥ ~3 h → ~4–5 min). Mechanism: Power Platform Solutions with single-responsibility child flows,
 *     recursive logic and OOP-like design patterns.
 *   - ParaGuardian: the owner was the sole software developer on the team capstone. Feature statuses come from the
 *     records' own wording (Implemented / Designing / Developing). The STM32H745 core configuration is not in any record,
 *     so the evidence keeps "STM32H7".
 *   - Javier's DMA / FreeRTOS-notification / KDTree-allocation work: no record mentions it (verified by a full-text scan),
 *     so nothing is attributed to ParaGuardian; the 270 KB search-structure item stays under SOAR.
 */
import { createHash } from "node:crypto";
import pg from "pg";
import { statementHash } from "../lib/profile/backfill";

const LOCAL = "postgresql://prorez@127.0.0.1:5433";
const SOURCE_DB = "prorez_affirm", TARGET_DB = "prorez_cl_b";
const OWNER = "00000000-0000-0000-0000-000000000001";
const BASIS = "Owner-confirmed in the Cover Letter Studio review (2026-12-10)";

const ATCO_OLD = "Re-engineered Power Automate workflows, cutting memory consumption from 2–3 GB to under 600 MB and processing time from about 2 minutes to 15 seconds";
const ATCO_NEW = "Redesigned Power Automate workflows as Power Platform Solutions built from single-responsibility child flows with recursive logic and OOP-like design patterns, cutting processing time from about 2 minutes to 15 seconds, memory use from 2–3 GB to under 600 MB, and my own bug-fix turnaround from at least about 3 hours to about 4–5 minutes";
const ATCO_DETAIL = {
  problem: null,
  action: "Redesigned the workflows as Power Platform Solutions composed of single-responsibility child flows.",
  mechanism: "Single-responsibility child flows inside Power Platform Solutions, with recursive logic and OOP-like design patterns.",
  outcome: "Processing time fell from about 2 minutes to 15 seconds and memory use from 2–3 GB to under 600 MB; the owner's own bug-fix turnaround fell from at least about 3 hours to about 4–5 minutes.",
  validation: null,
  limitations: [
    "One redesign with three outcomes: never present these as separate projects.",
    "The bug-fix turnaround is the owner's personal debugging time, not a team or organisation-wide improvement.",
    "The older 4 GB to 400 MB figure is archived; do not combine it with these numbers.",
  ],
};
const BUGFIX_METRIC = { name: "personal bug-fix turnaround", unit: "minutes", baselineLow: 180, baselineHigh: null, resultLow: 4, resultHigh: 5, qualifier: "approx", originalText: "at least about 3 hours to about 4–5 minutes", context: "The owner's own time to find and fix a workflow bug.", attribution: "personal" };

const PG = {
  acquisition: { text: "Implemented a FreeRTOS sensor-acquisition pipeline on an STM32H7", involvement: "implemented", status: "implemented",
    limitations: ["Board recorded as STM32H7; the STM32H745 core configuration is not documented in the records."] },
  fusion: { text: "Designing a sensor-fusion pipeline that combines Madgwick", involvement: "designed", status: "planned",
    limitations: ["Being designed: do not describe the fusion pipeline as implemented or running."] },
  device: { text: "Developing, with a capstone team, an embedded safety device", involvement: "implemented", status: "unknown",
    limitations: ["Team capstone: the owner was the sole software developer; hardware and other work belong to teammates.", "The device's features are future-tense in the record (\"will estimate\"); not yet confirmed as working."] },
} as const;

type Op = { kind: string; target: string; before: unknown; after: unknown };
/** jsonb reorders keys, so compare canonically. */
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));

async function plan(c: pg.Client): Promise<{ ops: Op[]; apply: (c: pg.Client) => Promise<void> }> {
  const ops: Op[] = [];
  const steps: ((c: pg.Client) => Promise<unknown>)[] = [];
  const atco = (await c.query(`select k.id, k.title, k.detail, k.legacy_accomplishment_id l from contributions k where k.user_id=$1 and (k.title=$2 or k.title=$3)`, [OWNER, ATCO_OLD.slice(0, 160), ATCO_NEW.slice(0, 160)])).rows[0];
  if (!atco) throw new Error("ATCO contribution not found by its current text.");
  if (atco.title !== ATCO_NEW.slice(0, 160)) {
    ops.push({ kind: "contribution.update", target: `ATCO redesign (${atco.id})`, before: { title: atco.title, detail: atco.detail }, after: { title: ATCO_NEW.slice(0, 160), detail: ATCO_DETAIL, ownershipBasis: BASIS } });
    steps.push((c) => c.query(`update contributions set title=$2, detail=$3, ownership_basis=$4, owner_edited_at=now(), version=version+1, updated_at=now() where id=$1`, [atco.id, ATCO_NEW.slice(0, 160), ATCO_DETAIL, BASIS]));
  }
  const claim = (await c.query(`select id, statement from evidence_claims where contribution_id=$1 and claim_type='action'`, [atco.id])).rows[0];
  if (claim && claim.statement !== ATCO_NEW) {
    ops.push({ kind: "claim.update", target: `ATCO action claim (${claim.id})`, before: claim.statement, after: ATCO_NEW });
    steps.push((c) => c.query(`update evidence_claims set statement=$2, statement_hash=$3, updated_at=now() where id=$1`, [claim.id, ATCO_NEW, statementHash(ATCO_NEW)]));
  }
  if (claim) {
    const has = (await c.query(`select 1 from evidence_metrics where claim_id=$1 and name=$2`, [claim.id, BUGFIX_METRIC.name])).rowCount;
    if (!has) {
      ops.push({ kind: "metric.insert", target: `ATCO action claim (${claim.id})`, before: null, after: BUGFIX_METRIC });
      const m = BUGFIX_METRIC;
      steps.push((c) => c.query(`insert into evidence_metrics (user_id, claim_id, name, unit, baseline_low, baseline_high, result_low, result_high, qualifier, original_text, context, attribution) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [OWNER, claim.id, m.name, m.unit, m.baselineLow, m.baselineHigh, m.resultLow, m.resultHigh, m.qualifier, m.originalText, m.context, m.attribution]));
    }
  }
  if (atco.l) {
    const acc = (await c.query(`select id, text from resume_accomplishments where id=$1`, [atco.l])).rows[0];
    if (acc && acc.text !== ATCO_NEW) {
      ops.push({ kind: "accomplishment.update", target: `ATCO bullet (${acc.id})`, before: acc.text, after: ATCO_NEW });
      steps.push((c) => c.query(`update resume_accomplishments set text=$2, updated_at=now() where id=$1`, [acc.id, ATCO_NEW]));
    }
  }
  for (const [name, p] of Object.entries(PG)) {
    const k = (await c.query(`select k.id, k.ownership, k.ownership_basis, k.involvement, k.implementation_status, k.enriched, k.detail from contributions k join resume_accomplishments a on a.id=k.legacy_accomplishment_id where k.user_id=$1 and a.text like $2`, [OWNER, `${p.text}%`])).rows[0];
    if (!k) throw new Error(`ParaGuardian ${name} contribution not found by its current text.`);
    const after = { ownership: "owner_confirmed", ownershipBasis: `${BASIS}: sole software developer on the ParaGuardian capstone team`, involvement: p.involvement, implementationStatus: p.status, enriched: true, detail: { problem: null, action: null, mechanism: null, outcome: null, validation: null, limitations: p.limitations } };
    const same = k.ownership === after.ownership && k.ownership_basis === after.ownershipBasis && k.involvement === after.involvement && k.implementation_status === after.implementationStatus && k.enriched === true && canon(k.detail) === canon(after.detail);
    if (same) continue;
    ops.push({ kind: "contribution.update", target: `ParaGuardian ${name} (${k.id})`, before: { ownership: k.ownership, involvement: k.involvement, implementationStatus: k.implementation_status, enriched: k.enriched }, after });
    steps.push((c) => c.query(`update contributions set ownership=$2, ownership_basis=$3, involvement=$4, implementation_status=$5, enriched=true, detail=$6, owner_edited_at=now(), version=version+1, updated_at=now() where id=$1`,
      [k.id, after.ownership, after.ownershipBasis, after.involvement, after.implementationStatus, after.detail]));
  }
  return { ops, apply: async (c) => { for (const s of steps) await s(c); } };
}

const manifestHash = (ops: Op[]) => createHash("sha256").update(JSON.stringify(ops.map((o) => [o.kind, o.after]))).digest("hex").slice(0, 16);

async function main() {
  const cmd = process.argv[2];
  if (cmd === "manifest") {
    const c = new pg.Client(`${LOCAL}/${SOURCE_DB}`); await c.connect();
    try { const { ops } = await plan(c); console.log(JSON.stringify({ manifestHash: manifestHash(ops), operations: ops.length, ops }, null, 2)); } finally { await c.end(); }
    return;
  }
  if (cmd === "apply") {
    const admin = new pg.Client(`${LOCAL}/postgres`); await admin.connect();
    try {
      const exists = (await admin.query(`select 1 from pg_database where datname=$1`, [TARGET_DB])).rowCount;
      if (!exists) await admin.query(`create database ${TARGET_DB} template ${SOURCE_DB}`);
    } finally { await admin.end(); }
    const c = new pg.Client(`${LOCAL}/${TARGET_DB}`); await c.connect();
    try {
      await c.query("begin");
      const { ops, apply } = await plan(c);
      await apply(c);
      await c.query("commit");
      const again = await plan(c);
      console.log(JSON.stringify({ database: TARGET_DB, applied: ops.length, manifestHash: manifestHash(ops), secondRunOps: again.ops.length }));
    } catch (e) { await c.query("rollback").catch(() => {}); throw e; } finally { await c.end(); }
    return;
  }
  console.error("usage: letter-cl-b-evidence.ts manifest|apply"); process.exit(2);
}
main().catch((e) => { console.error(e); process.exit(1); });
