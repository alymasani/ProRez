/**
 * Evidence eligibility policy for direct generation (owner decision 2026-12-08, "expanded", 63 units on the Affirm record).
 *
 * An entry's master-record note can mark it "to confirm". The reason matters:
 *  - dates only ("Dates: Date to confirm"): the work itself is verified, so it is eligible and rendered without dates;
 *  - attribution ("personal scope / team or solo / role to confirm"): the candidate took part, personal scope is unknown,
 *    so it is eligible as TEAM work only (`attribution: "team"`), and the fact guard blocks individual-ownership wording;
 *  - anything else: genuine uncertainty, excluded.
 * Accomplishments must be verified, not archived and not unreviewed Project Builder drafts, whatever the entry.
 * Records (education, certification, training) keep only verified, non-archived lines (drops superseded education facts).
 *
 * "strict" reproduces the earlier 41-unit policy (no "to confirm" entry is eligible).
 */
import { createHash } from "node:crypto";
import { TO_CONFIRM, type Evidence, type EvidenceAccomplishment, type EvidenceExperience } from "../studio/master";
import { generatorFromEnv, isDirectGenerator } from "./config";

export type EligibilityPolicy = "strict" | "expanded";
export type EntryConfirmation = "none" | "dates_only" | "attribution" | "uncertain";

const DATES_CLAUSE = /\bdates?\s*:\s*(?:date\s+)?to (?:confirm|verify)\.?/gi;
const ATTRIBUTION_CLAUSE = /\b(?:(?:personal|individual)\s+(?:scope|contribution|role)|team or solo|solo or team|role|ownership|contribution)\s+(?:is\s+)?to (?:confirm|verify)\.?/gi;
const RECORD_KINDS = ["education", "certification", "training"];

/**
 * Placed FIRST in the entry note: M15's writer shows only the first 300 characters of an entry's note, so the rule must
 * survive truncation for every architecture to see the same safeguard (cross-role experiment, 2026-12-09).
 */
export const TEAM_ATTRIBUTION_NOTE =
  "TEAM WORK, personal scope unconfirmed: write every bullet as team work (\"with a team…\", \"as part of…\", \"contributed to…\"); never as sole ownership, leadership or a personal result.";

/** Why (if at all) an entry's note marks it as unconfirmed. */
export function entryConfirmation(description: string): EntryConfirmation {
  if (!TO_CONFIRM.test(description)) return "none";
  const withoutDates = description.replace(DATES_CLAUSE, " ");
  const withoutAttribution = withoutDates.replace(ATTRIBUTION_CLAUSE, " ");
  if (TO_CONFIRM.test(withoutAttribution)) return "uncertain";
  if (withoutDates !== withoutAttribution) return "attribution";
  return "dates_only";
}

const usable = (a: EvidenceAccomplishment, x: EvidenceExperience) => !a.archived && a.verification === "verified" && x.source !== "project_builder";

/** The note the model and the guard see in place of the "to confirm" wording (never matches TO_CONFIRM). */
function policyDescription(x: EvidenceExperience, c: EntryConfirmation): string {
  if (c === "dates_only") return `${x.description.replace(DATES_CLAUSE, " ").replace(/\s{2,}/g, " ").trim()} Dates are not recorded; show no dates.`.trim();
  if (c === "attribution") return `${TEAM_ATTRIBUTION_NOTE} ${x.description.replace(ATTRIBUTION_CLAUSE, " ").replace(/\s{2,}/g, " ").trim()}`.trim();
  return x.description;
}

export interface EligibilityInventory {
  policy: EligibilityPolicy;
  eligible: number;
  byClass: { verified: number; datesOnly: number; teamAttributed: number };
  excluded: { id: string; entry: string; text: string; reason: string }[];
}

export function applyEligibility(evidence: Evidence, policy: EligibilityPolicy): { evidence: Evidence; inventory: EligibilityInventory } {
  const excluded: EligibilityInventory["excluded"] = [];
  const byClass = { verified: 0, datesOnly: 0, teamAttributed: 0 };
  const experiences: EvidenceExperience[] = [];
  for (const x of evidence.experiences) {
    if (RECORD_KINDS.includes(x.kind)) {
      for (const a of x.accomplishments.filter((a) => !usable(a, x))) excluded.push({ id: a.id, entry: x.title, text: a.text, reason: a.archived ? "archived" : `record line not verified (${a.verification}): superseded or unconfirmed` });
      experiences.push({ ...x, accomplishments: x.accomplishments.filter((a) => usable(a, x)) });
      continue;
    }
    const c = entryConfirmation(x.description);
    const entryOk = c === "none" || (policy === "expanded" && (c === "dates_only" || c === "attribution"));
    const kept: EvidenceAccomplishment[] = [];
    for (const a of x.accomplishments) {
      const reason = a.archived ? "archived"
        : x.source === "project_builder" ? "unreviewed Project Builder draft"
        : a.verification !== "verified" ? `not verified (${a.verification})`
        : !entryOk ? (c === "uncertain" ? "entry details are uncertain in the master record" : `entry marked to confirm (${c.replace("_", " ")}; strict policy)`)
        : null;
      if (reason) { excluded.push({ id: a.id, entry: x.title, text: a.text, reason }); continue; }
      kept.push(a);
    }
    if (!kept.length) continue;
    // The entry note asks to confirm personal scope, but the owner has since confirmed personal ownership of EVERY unit
    // shown from it (structured evidence, ownership "owner_confirmed"): the question is answered, so the team safeguard
    // no longer applies. One unconfirmed unit keeps the whole entry as team work (nothing is inferred).
    const resolved = c === "attribution" && kept.every((a) => a.structured?.ownership === "owner_confirmed");
    const base = resolved ? { ...x, description: x.description.replace(ATTRIBUTION_CLAUSE, " ").replace(/\s{2,}/g, " ").trim() } : x;
    const eff: EntryConfirmation = resolved ? entryConfirmation(base.description) : c;
    for (let i = 0; i < kept.length; i++) { if (eff === "dates_only") byClass.datesOnly++; else if (eff === "attribution") byClass.teamAttributed++; else byClass.verified++; }
    experiences.push({ ...base, accomplishments: kept, description: entryOk ? policyDescription(base, eff) : x.description, ...(eff === "attribution" && entryOk ? { attribution: "team" as const } : resolved ? { attribution: "units" as const } : {}) });
  }
  return {
    evidence: { ...evidence, experiences },
    inventory: { policy, eligible: byClass.verified + byClass.datesOnly + byClass.teamAttributed, byClass, excluded },
  };
}

/**
 * Sole-authorship wording. Confirming personal ownership of each accomplishment does not establish sole authorship of
 * the project, so this stays blocked for "units" entries; leadership verbs are bound per unit by its recorded involvement.
 */
export const SOLE_CLAIM = /(?<![-/\w])(?:single-handedly|solely|sole\s+(?:developer|engineer|author|contributor|owner)|independently|by myself|on my own|alone)\b/i;
/** Wording that claims individual ownership or leadership (blocked for team-attributed entries). */
export const INDIVIDUAL_CLAIM = /(?<![-/\w])(?:led|co-led|spearhead(?:ed|ing)|headed|directed|managed|owned|architected|single-handedly|solely|independently|personally|by myself|on my own)\b/i;
/** Wording that frames work as a team's. */
export const TEAM_FRAMING = /\b(?:team(?:mates?|'s)?|group|capstone team|with (?:a|the|\d+|two|three|four|five|six)\b|as part of|as a member|collaborat\w*|co-?(?:built|building|developed|developing|designed|designing|wrote|writing|led)|contribut(?:ed|ing)|jointly|together)\b/i;

/**
 * Studio evidence policy (M17 S1). `legacy` = the evidence as loaded (pre-M17 behaviour, the default). A direct generator
 * uses `expanded` unless PROREZ_INTEL_ELIGIBILITY says otherwise, so generation, the fact guard, the critique and
 * recommendation application all see the same units and the same team-attribution safeguard.
 */
export type StudioEligibility = "legacy" | EligibilityPolicy;
export function eligibilityFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): StudioEligibility {
  const v = env.PROREZ_INTEL_ELIGIBILITY?.trim();
  if (v === "legacy" || v === "strict" || v === "expanded") return v;
  return isDirectGenerator(generatorFromEnv(env)) ? "expanded" : "legacy";
}

/** Applies a Studio policy. A non-legacy policy changes the evidence hash, so caches keyed on it never mix policies. */
export function studioEvidence(evidence: Evidence, policy: StudioEligibility = eligibilityFromEnv()): Evidence {
  if (policy === "legacy") return evidence;
  const applied = applyEligibility(evidence, policy).evidence;
  return { ...applied, hash: createHash("sha256").update(JSON.stringify(["eligibility-v1", policy, evidence.hash])).digest("hex").slice(0, 32) };
}
