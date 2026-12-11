/**
 * M18 Bounded Production Reconciliation & Personal Voice Profile v1.0 Persistence.
 *
 *   plan   0 writes. Prints exact before/after operations and recomputed manifest hash.
 *   apply  Applies in ONE atomic transaction on DIRECT_URL and verifies idempotency (second plan = 0 ops).
 *
 * Scope (strictly owner-confirmed facts only; zero unresolved Alternative Agency or SOAR claims touched):
 *   1. ATCO Power Automate redesign (single redesign, 3 outcomes + personal bug-fix turnaround metric).
 *   2. ParaGuardian (Garmin-sponsored capstone, sole software developer; acquisition + fusion verified
 *      implemented at pinned commit f4049646e3a1 on alymasani/ParaGuardian; hardware excluded).
 *   3. Personal Voice Profile v1.0 (Dec 9, 2026) merged into master_resumes.letter_preferences.voiceProfile.
 */
import { createHash } from "node:crypto";
import pg from "pg";
import { statementHash } from "../lib/profile/backfill";
import { voiceProfileSchema } from "../lib/studio/voice-profile";

const BASIS = "Owner-confirmed in M18 & Cover Letter Studio review (2026-12-10/11)";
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
    "Separate from the Power Apps production application delivered in 3 weeks.",
  ],
};
const BUGFIX_METRIC = {
  name: "personal bug-fix turnaround",
  unit: "minutes",
  baselineLow: 180,
  baselineHigh: null,
  resultLow: 4,
  resultHigh: 5,
  qualifier: "approx",
  originalText: "at least about 3 hours to about 4–5 minutes",
  context: "The owner's own time to find and fix a workflow bug.",
  attribution: "personal",
};

const PG_UPDATES = {
  acquisition: {
    prefix: "Implemented a FreeRTOS sensor-acquisition pipeline on an STM32H7",
    involvement: "implemented",
    status: "implemented",
    limitations: ["Verified in alymasani/ParaGuardian@f4049646e3a1 (SensorDataHub, HalSpiDevice, Bmp585). Sole software developer; hardware work belongs to teammates."],
  },
  fusion: {
    prefix: "Designing a sensor-fusion pipeline that combines Madgwick",
    involvement: "implemented",
    status: "implemented",
    limitations: ["Firmware implementation verified in alymasani/ParaGuardian@f4049646e3a1 (MadgwickFilter.cpp, UnscentedKalmanFilter.hpp, Milestone 9 kinematic vertical estimator & synthetic benchmark). Hardware flight validation is separate from firmware implementation."],
  },
  device: {
    prefix: "Developing, with a capstone team, an embedded safety device",
    involvement: "implemented",
    status: "implemented",
    limitations: ["Garmin-sponsored university engineering capstone (not employment at Garmin); owner was the sole software developer; hardware belongs to teammates."],
  },
} as const;

const VOICE_PROFILE_V1 = voiceProfileSchema.parse({
  version: 1,
  items: [
    {
      id: "vp-int-1",
      kind: "interest",
      text: "Enjoys getting into the technical weeds of difficult engineering problems and understanding root causes and underlying engineering mechanisms.",
      status: "owner_confirmed",
      scope: "reusable",
      scopeKey: null,
      evidenceIds: [],
      source: "Personal Voice Profile v1.0 (2026-12-09)",
      updatedAt: "2026-12-09",
    },
    {
      id: "vp-mot-1",
      kind: "motivation",
      text: "Finds satisfaction in persisting through unsuccessful attempts until discovering a working technical breakthrough.",
      status: "owner_confirmed",
      scope: "reusable",
      scopeKey: null,
      evidenceIds: [],
      source: "Personal Voice Profile v1.0 (2026-12-09)",
      updatedAt: "2026-12-09",
    },
    {
      id: "vp-goal-1",
      kind: "goal",
      text: "Aspires to become a versatile, adaptable software engineer across complex technical domains.",
      status: "owner_confirmed",
      scope: "reusable",
      scopeKey: null,
      evidenceIds: [],
      source: "Personal Voice Profile v1.0 (2026-12-09)",
      updatedAt: "2026-12-09",
    },
    {
      id: "vp-id-1",
      kind: "identity",
      text: "Brings problem narrowing, rapid learning, dedication, and strong intrinsic motivation to engineering work.",
      status: "owner_confirmed",
      scope: "reusable",
      scopeKey: null,
      evidenceIds: [],
      source: "Personal Voice Profile v1.0 (2026-12-09)",
      updatedAt: "2026-12-09",
    },
  ],
  style: {
    formality: "balanced",
    technicalDetail: "deep",
    directness: "direct",
    sentenceStyle: "Reflective, technically curious, direct, and cause-and-effect-oriented.",
    vocabulary: "Precise engineering mechanisms and concrete outcomes; no filler or flattery.",
    openingStyle: "Lead with concrete technical substance or problem-solving perspective; never a formulaic 'For the <role> at <company>' opener.",
    closingStyle: "Concise, grounded, and direct.",
    dislikedPhrases: [],
    aiMention: "natural",
  },
  samples: [],
});

type Op = { kind: string; target: string; before: unknown; after: unknown };
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));

async function plan(c: pg.Client): Promise<{ ownerId: string; ops: Op[]; apply: (c: pg.Client) => Promise<void> }> {
  const userRow = (await c.query(`select user_id from master_resumes order by updated_at desc limit 1`)).rows[0];
  if (!userRow) throw new Error("No master_resumes row found");
  const ownerId: string = userRow.user_id;
  const ops: Op[] = [];
  const steps: ((c: pg.Client) => Promise<unknown>)[] = [];

  // 1. ATCO Power Automate redesign
  const atco = (await c.query(`select k.id, k.title, k.detail, k.legacy_accomplishment_id l from contributions k where k.user_id=$1 and (k.title=$2 or k.title=$3)`, [ownerId, ATCO_OLD.slice(0, 160), ATCO_NEW.slice(0, 160)])).rows[0];
  if (atco) {
    if (atco.title !== ATCO_NEW.slice(0, 160) || canon(atco.detail) !== canon(ATCO_DETAIL)) {
      ops.push({ kind: "contribution.update", target: `ATCO redesign (${atco.id})`, before: { title: atco.title }, after: { title: ATCO_NEW.slice(0, 160), detail: ATCO_DETAIL, ownershipBasis: BASIS } });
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
          [ownerId, claim.id, m.name, m.unit, m.baselineLow, m.baselineHigh, m.resultLow, m.resultHigh, m.qualifier, m.originalText, m.context, m.attribution]));
      }
    }
    if (atco.l) {
      const acc = (await c.query(`select id, text from resume_accomplishments where id=$1`, [atco.l])).rows[0];
      if (acc && acc.text !== ATCO_NEW) {
        ops.push({ kind: "accomplishment.update", target: `ATCO bullet (${acc.id})`, before: acc.text, after: ATCO_NEW });
        steps.push((c) => c.query(`update resume_accomplishments set text=$2, updated_at=now() where id=$1`, [acc.id, ATCO_NEW]));
      }
    }
  }

  // 2. ParaGuardian contributions (verified against alymasani/ParaGuardian@f4049646e3a1)
  for (const [name, p] of Object.entries(PG_UPDATES)) {
    const k = (await c.query(`select k.id, k.ownership, k.ownership_basis, k.involvement, k.implementation_status, k.enriched, k.detail from contributions k join resume_accomplishments a on a.id=k.legacy_accomplishment_id where k.user_id=$1 and a.text like $2`, [ownerId, `${p.prefix}%`])).rows[0];
    if (!k) continue;
    const after = {
      ownership: "owner_confirmed",
      ownershipBasis: `${BASIS}: sole software developer on the ParaGuardian capstone team`,
      involvement: p.involvement,
      implementationStatus: p.status,
      enriched: true,
      detail: { problem: null, action: null, mechanism: null, outcome: null, validation: null, limitations: p.limitations },
    };
    const same = k.ownership === after.ownership && k.ownership_basis === after.ownershipBasis && k.involvement === after.involvement && k.implementation_status === after.implementationStatus && k.enriched === true && canon(k.detail) === canon(after.detail);
    if (same) continue;
    ops.push({ kind: "contribution.update", target: `ParaGuardian ${name} (${k.id})`, before: { ownership: k.ownership, involvement: k.involvement, status: k.implementation_status }, after: { ownership: after.ownership, involvement: after.involvement, status: after.implementationStatus } });
    steps.push((c) => c.query(`update contributions set ownership=$2, ownership_basis=$3, involvement=$4, implementation_status=$5, enriched=true, detail=$6, state='approved', owner_edited_at=now(), version=version+1, updated_at=now() where id=$1`,
      [k.id, after.ownership, after.ownershipBasis, after.involvement, after.implementationStatus, after.detail]));
  }

  // 3. Personal Voice Profile v1.0 persisted into master_resumes.letter_preferences.voiceProfile
  const mr = (await c.query(`select user_id, letter_preferences from master_resumes where user_id=$1`, [ownerId])).rows[0];
  const currentPrefs = (mr?.letter_preferences ?? {}) as Record<string, unknown>;
  if (canon(currentPrefs.voiceProfile ?? null) !== canon(VOICE_PROFILE_V1)) {
    const nextPrefs = { ...currentPrefs, voiceProfile: VOICE_PROFILE_V1 };
    ops.push({ kind: "master_resume.voice_profile", target: `master_resumes (${ownerId})`, before: currentPrefs.voiceProfile ? "existing" : null, after: { version: 1, items: VOICE_PROFILE_V1.items.length } });
    steps.push((c) => c.query(`update master_resumes set letter_preferences=$2, updated_at=now() where user_id=$1`, [ownerId, nextPrefs]));
  }

  return { ownerId, ops, apply: async (c) => { for (const s of steps) await s(c); } };
}

const manifestHash = (ops: Op[]) => createHash("sha256").update(JSON.stringify(ops.map((o) => [o.kind, o.target, o.after]))).digest("hex").slice(0, 16);

async function main() {
  const cmd = process.argv[2] ?? "plan";
  const c = new pg.Client({ connectionString: process.env.DIRECT_URL });
  await c.connect();
  try {
    if (cmd === "plan") {
      const { ops } = await plan(c);
      console.log(JSON.stringify({ mode: "plan", manifestHash: manifestHash(ops), operations: ops.length, ops }, null, 2));
      return;
    }
    if (cmd === "apply") {
      await c.query("begin");
      const { ops, apply } = await plan(c);
      const hash = manifestHash(ops);
      await apply(c);
      await c.query("commit");
      const again = await plan(c);
      console.log(JSON.stringify({ mode: "apply", manifestHash: hash, applied: ops.length, secondRunOps: again.ops.length, ops }, null, 2));
      return;
    }
    throw new Error("usage: m18-prod-reconcile.ts plan|apply");
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    await c.end();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
