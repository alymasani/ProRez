# Autofill resolver v2: hybrid semantic field resolution

Status: `[V]` offline (unit, DB, e2e below) · `[D]` off by default · `[PEND]` owner activation + production migration.
Date: 2026-12-18. Live model calls made while building it: **0**.

## 1. Audit findings (before this change)

| # | Finding | Evidence |
|---|---|---|
| A1 | Identification was one regex pass (`intents.ts` `RULES` + `matchIntent`) plus an **exact** normalized-question lookup in the Answer Bank. No alias layer, no similarity, no reuse of past mappings, no model fallback. | `lib/autofill/resolve.ts` `resolveField` |
| A2 | The rules already had a good safety core worth keeping: sensitive detection first, qualifier ("none") contexts, yes/no questions never take a profile fact, facets (jurisdiction, temporal, polarity) on Answer Bank matches, unique-option matching, abstention. | `intents.ts`, `resolve.ts` |
| A3 | **v1 false positives** found by the new held-out traps: "Phone interview availability" → phone number; "Company LinkedIn page" → owner's LinkedIn; "University you'd like us to recruit from" → owner's school; "Email of the person who referred you" → owner's email; bare "Name"/"Email" in a "References"/"Emergency contact" section → owner's values. | `semantic/calibration.test.ts`, `semantic.test.ts` |
| A4 | **v1 polarity gap:** a yes/no value reached through an intent (Application Profile `openToRelocate`, or an intent-level Answer Bank match) also answered "Are you **un**willing to relocate?" and compound questions ("…relocate **and do you** have a car?"). `unwilling` was not a negation word. | `resolve.ts`, `intents.ts` `extractFacets` |
| A5 | **M21 bug:** `buildApplicationSnapshot` did `String(item.value)` on a `FillValue` object, so derived snapshot answers (Telegram review text and integrity hash) read `[object Object]`. M21 is off, so no production snapshot carried it. | `lib/quick-apply/m21/snapshot.ts` |
| A6 | Separation already existed for DOM execution and read-back (`extension/src/content/widgets.ts`, `FillStatus`), which this change keeps untouched. | extension |
| A7 | Pre-existing e2e failure unrelated to this work: `adversarial.spec.ts` "refuses forged … replayed requests" expects `seq + 101`, gets `seq + 102`. Fails identically on `HEAD` with these changes stashed. | e2e run 2026-12-18 |

## 2. Architecture

Four responsibilities, each in its own place:

1. **Field context** (`lib/autofill/semantic/context.ts`): label, html label, aria, legend, placeholder, help text (`describedBy`), identifiers, section, control class, options signature, length limit, facets, yes/no form, compound, long-form, sensitive category, duplicate-label detection. The scanner already captured all of these, so the extension protocol did not change (only optional `PlanItem.resolution` / `PlanItem.exception` were added).
2. **Identification** (in authority order; each stage runs only for fields the earlier ones left as an unfamiliar question):
   - deterministic rules (`intents.ts`, unchanged order, tightened qualifiers);
   - **knowledge base** (`semantic/knowledge.ts`, table `autofill_field_mappings`): owner corrections (`verified` / `rejected`), AI proposals (`proposed`), promotions (`verified_fill`). Holds question → canonical id, **never a value**;
   - **semantic matcher** (`semantic/semantic.ts` + `canonical.ts`): concept normalization (synonyms collapse, filler drops), weighted F1 against canonical alias phrases, mandatory identity concepts per canonical id, and the existing rule's qualifier contexts as hard guards. No embeddings and no model;
   - **batched AI** (`semantic/ai.ts`): one call per scanned form, identification only.
3. **Answer resolution**: `resolveField` only. Values come from verified facts, the confirmed Answer Bank and the Application Profile. v2 adds unique-only transformations (`semantic/transform.ts`): Yes/No-prefixed options, codes and parentheticals, country aliases, degree levels, and residency yes/no ("Do you currently reside in Canada?") from verified location facts.
4. **DOM execution and read-back**: unchanged (extension).

Canonical ids are the existing intents, so the Answer Bank, facts, rules and knowledge base share one vocabulary. Nothing is keyed by employer or portal, so the same path serves Greenhouse, Lever, Ashby, Workday and custom portals (the descriptor format is portal-independent).

### Safety invariants (tested)
- Sensitive, legal and consent fields are decided before identification and are never identified by similarity or AI (owner decision `[O]` in `DECISIONS.md` stands). Work authorization stays manual by default, with the jurisdiction-exact Application Profile reference shown; a CA answer never appears for a US question. Since 2026-12-18 it can be filled only behind `PROREZ_AUTOFILL_WORK_AUTH=on` **and** a per-country owner opt-in with a fresh confirmation (`docs/m22/WORKSTREAM_A_AUTOFILL.md` §3).
- The AI never sees or returns a value. Allowed ids = ids with a verified value (`groundedIds`), so an identification cannot lead to an invented answer. Model output is re-checked: unknown or disallowed id, confidence < 0.85, or any qualifier guard → abstain.
- Never sent to the AI: sensitive, long-form, compound, duplicate and other-person fields; labels > 200 characters; files and unsupported controls.
- A yes/no value saved for an intent answers only an affirmative, single question (negated and compound → exception), in v1 and v2.
- Owner decisions in the knowledge base are never downgraded by a later AI proposal.

### Calibrated thresholds
| Stage | Accept | Otherwise |
|---|---|---|
| Semantic | confidence ≥ 0.80 and margin to the runner-up ≥ 0.20 (confidence = score × min(1, 0.6 + 2·margin)) | score ≥ 0.35 → `low_confidence` exception (AI candidate); else `unfamiliar` |
| AI | confidence ≥ 0.85 **and** all guards pass **and** a verified value fits the control | abstain; "no field" answers cached as proposed-null (no repeat call) |
| Knowledge | `verified` = 1.0; `proposed` reused only if ≥ 0.85 and only for the exact options signature | `rejected` blocks semantic + AI |

Held-out calibration corpus (labels not used to write aliases, `calibration.test.ts`): **25/28 paraphrases resolved (89%), 0 wrong fills, 0/28 traps filled**. The floor is pinned at 0.85. The 3 misses score as `low_confidence` candidates and would go to the AI fallback.

### Exceptions (what the owner sees)
`PlanItem.exception`: `unfamiliar`, `low_confidence`, `ambiguous`, `compound`, `negated`, `long_form`, `duplicate`, `owner_rejected`, `no_verified_value`, `other_person`. M21 preflight copies it to `missingMaterialAnswers[].exception`; the snapshot's `unresolvedQuestions` (Telegram review) lists only these genuine exceptions, so routine fields arrive pre-resolved and the owner's normal action stays the binary approval.

## 3. Integration
- Flags (both **off**): `PROREZ_AUTOFILL_RESOLVER=v2`; `PROREZ_AUTOFILL_AI_FALLBACK=on` (needs v2; provider `PROREZ_AUTOFILL_AI_PROVIDER`, default `codex`, low effort). Code: `semantic/config.ts`.
- Entry point `semantic/service.ts` `resolvePlan` is used by `resolveForSession` (extension) and `runPackagePortalPreflight` (M21, before snapshot and Telegram review). With v2 off both paths run the unchanged v1 resolver with no extra queries.
- `recordReport`: a read-back of `filled_verified` is recorded as execution evidence only (`fill_verified_count`). It no longer promotes a mapping: confirmation is bound to the owner-approved M21 package (see `docs/m22/WORKSTREAM_A_AUTOFILL.md` §2, superseding the earlier read-back promotion).
- AI usage is recorded as `purpose: "autofill_identify"` with `promptVersion: autofill-identify-v1`.
- Migration `20270130000000_autofill_field_mappings` (additive, RLS on, anon/authenticated revoked, CHECK constraints). **Not applied to production.** Until applied, the knowledge base reads as empty and writes are skipped with one warning; the resolver still works.
- Resume Studio, approval boundaries and the M21 execution flags are untouched.

## 4. Tests (2026-12-18)
| Suite | Result |
|---|---|
| `tsc --noEmit` | clean |
| ESLint (`lib/autofill`, `lib/quick-apply/m21`, new DB test) | 0 errors |
| Unit, full (`vitest run`) | **1,593 / 1,593** (122 files); new: `semantic.test.ts` 66, `calibration.test.ts` 2, `service.test.ts` 3, M21 snapshot regression 1 |
| DB targeted (`autofill-field-mappings` 4 new, `m20-autofill`, `m21-authorized-apply`, `m19-quick-apply`, `migrations`, `telegram-blockers`) | **76 / 76** |
| Extension e2e | autofill + stage2 + m21-dispatcher: 3 passed, 1 skipped; adversarial: 4 passed, **1 failed (pre-existing, A7)** |
| Stage 1 e2e | **11 / 11** |
| `npm run build` | not run (it writes `.next`, which the owner's running `web:cloud` dev server uses) |

## 5. Remaining limitations
- The semantic matcher is lexical-conceptual (synonyms + aliases), not an embedding model. Wording outside the vocabulary falls to the AI (if enabled) or to the owner.
- Owner corrections exist as a service (`recordOwnerCorrection`) and DB table, but there is no UI yet in `/settings/answers` or the side panel.
- Work authorization and sponsorship remain manual by owner decision; with v2 they are still the most common exception on Canadian forms.
- Free-writing questions (motivation, examples) are `long_form` exceptions; drafting them is M20C work, not identification.
- Repeated sections beyond entry 1, date pickers, checkbox groups and custom Yes/No buttons stay manual (unchanged).
- The AI fallback has not been run against a live model; calibration of its 0.85 threshold is by design only until a synthetic live benchmark is approved.
- Polarity now treats `unwilling`, `didnt`, `wont`, … as negation; an older Answer Bank entry saved under the affirmative facet for such a question will no longer match (the safe direction).

## 6. Expected AI usage
- v2 offline stages: 0 calls.
- AI fallback on: at most 1 call per scanned form, only when some field is still unfamiliar and some canonical id has a verified value. Measured prompt size: ~620 input tokens for 1 field, ~800 for 4, ~1,100 for 10, ~1,900 at the 25-field cap; output ~25 tokens per field (Codex reasoning tokens extra, not measured).
- Typical form after the offline stages: 0–4 unfamiliar non-sensitive fields → ~0.6–0.8k input + ~0.1k output per application. At ~10 applications/day: ≤ 10 calls/day initially, falling as the knowledge base caches mappings and "no field" answers (a repeated question is never sent twice).

## 7. Hardening (2026-12-18)
Approval-bound mapping confirmation, mapping scope/qualifiers/versioning/expiry, the expanded Application Profile, opt-in work-authorization answers, the owner mapping page, the 179-case benchmark and the replay-test fix are described in `docs/m22/WORKSTREAM_A_AUTOFILL.md`.
