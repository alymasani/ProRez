# M22 Stage 1: ATS scoring fixes, evidence utilization and evidence proposals

Date: 2026-12-21 · Status: `[V]` offline, **uncommitted**, gate still OFF (`PROREZ_RESUME_QUALITY_GATE` unset).
Baseline: `ATS_SCORING_AUDIT.md`. Model calls: **0**. Production writes: **none** (read-only benchmark and proposal dry run).

The Astra Medium writer, Composition v2.2, Resume Studio prompts, critic, Jake's template and the deterministic ATS rubric are unchanged.

## 1. Score labels and gate thresholds (`resume-quality-v2`)

The three measures are now computed, stored and shown separately:

| Measure | Rubric | Gate role |
|---|---|---|
| ATS (deterministic) | `ats-compat-v1` (`atsCompatibility`) | 75 % minimum, 80 % preferred |
| Qualification match | `qualification-v3.1` (full posting) | reported; drives the evidence-limited verdict and the planner |
| Evidence utilization | document ÷ record coverage | ≥ 90 %, and no record-supported mandatory requirement left off the page |
| Hiring manager | unchanged | 70 % minimum, 80 % preferred |

- `runResumeReviewV3` now stores `deterministicAts` in each review (`lib/intelligence/pipeline.ts`). Older reviews fall back to `structuredAts()`, the same rubric computed from the stored content.
- **Statuses:**
  - **Mandatory qualification missing:** checked first; a mandatory requirement is confirmed unmet.
  - **Target achieved:** ATS ≥ 80, HM ≥ 80, utilization ≥ 90 % and no supported mandatory requirement omitted.
  - **Minimum achieved:** the same checks at 75 / 70.
  - **Evidence limited:** a gated measure fails and the planner can't honestly improve it.
  - **Improvement required:** any other case.
- **Planner:**
  - Objective: qualification score minus 25 per omitted supported mandatory requirement. Mandatory coverage therefore comes first, within the one-page limit.
  - It never lowers deterministic ATS by more than 2 points (`PROREZ_RESUME_ATS_TOLERANCE`).
  - It stops when utilization reaches 90 % with no omissions.
- **Acceptance:** a candidate is kept only if it does one of three things: raises qualification by at least 3, newly shows a mandatory requirement, or brings ATS back above the minimum. It also must not regress HM or ATS beyond tolerance.
- **Unavoidable omissions:** supported requirements that still don't fit on the page are listed in the gate report, the Studio card ("Left off the page") and the Quick Apply / Telegram quality line.
- **Labels fixed in:**
  - the Studio score lines and gate card (`intelligence-v3.tsx`);
  - the Quick Apply panel;
  - the Telegram and ready texts (`quick-apply/messages.ts`);
  - the Bridge status (`scores.ats`, `scores.utilization`).

  The old "ATS score" label on the qualification number is gone everywhere.

## 2. Semantic skill relationships (`lib/ats/taxonomy.ts`) and the v3.1 backstop

- **New concepts:**
  - real-time systems, microcontrollers, BLE, communication protocols;
  - publish-subscribe, event-driven architecture;
  - infrastructure as code, Ansible, k3s;
  - version control, programming language, code review;
  - software validation, data replay, AI-assisted development.
- **Part numbers:** `STM32H7…` and `ARM Cortex-M7` now resolve through pattern matching.
- **Three kinds of relation:**
  - **Exact:** an alias match.
  - **Hierarchical (`SATISFIES`, ≥ 0.85):** for example STM32 → ARM Cortex-M and microcontrollers; FreeRTOS → real-time systems; SPI/I2C/UART/CAN/BLE → communication protocols; Terraform → IaC; k3s → Kubernetes; Jenkins → CI/CD; Git → version control.
  - **Transferable (`TRANSFERS`, 0.5, never counted as a match):** for example data replay or HIL → software validation; Docker → Kubernetes; embedded → real-time systems.
- **`qualification-v3.1`** = v3 plus a deterministic backstop, used only for requirements the AI interpretation left unmatched:
  - **Where the evidence must come from:** a described page bullet that cites a *verified* master accomplishment.
  - **Both texts must contain the concept:** the page bullet and the cited record. This blocks keyword stuffing, since a bullet repeating "Kubernetes" without a record behind it earns nothing.
  - **The skills list never counts.** Evidence absent from the page never earns document credit.
  - **How credit is given:** an exact or hierarchical match earns contextual credit; a transferable match earns transferable credit.
- `coverage.ts`: the record memo key now includes a hash of the requirements. This fixes a latent bug where two contexts with the same key returned each other's ceilings.
- **Side effect (small, intended):** the new concepts slightly change composition relevance and fact-guard concept detection. Generic concepts (programming language, version control, protocols, microcontrollers) are excluded from the fact guard.

## 3. Evidence proposals (owner confirmation required)

- **Module:** `lib/profile/evidence-proposals.ts`. **Script:** `scripts/evidence/github-proposals.ts` (dry run by default; `--apply` writes).
- **What a proposal becomes:** an M16 contribution in `needs_review`, with:
  - its claims;
  - skills at level "exposure";
  - an audit event.

  None of it reaches résumé evidence until you approve it on `/evidence`.
- **Attribution classes:**
  - owner-authored;
  - AI-assisted (the basis must say so);
  - owner decision (involvement "designed");
  - teammate-authored (ownership "team", no personal-involvement claim, and a mandatory question to you).
- **Never auto-approved:** "owner confirmed" is never set. A proposal you've rejected is never re-created.
- **Manifest** (private, git-ignored, `docs/m22/private/evidence-proposals.json`): 16 proposals.

  | Source | Proposals |
  |---|---|
  | ProRez | 5 |
  | ParaGuardian | 3 |
  | SOAR | 2 |
  | Boardly | 3 (1 owner-authored, 2 teammate) |
  | ENSF 400 | 1 |
  | Fridge | 1 |
  | ENSF 519 | 1, skipped until you create its project entry |

- **Production dry run (read-only):** 15 would be created, 0 already exist, 1 skipped.

## 4. Benchmark (10 stored résumés covering the 7 audited jobs, read-only, 0 calls)

`scripts/resume/quality-gate-benchmark.ts --proposals …` · raw rows: `benchmarks/resume-quality/results/2026-12-21-v2.json` (git-ignored).

| Job (résumés) | ATS det. | Qual v3 → v3.1 | Record ceiling v3 → v3.1 → +proposals* | Utilization | Mandatory omitted (now → plan) | Status |
|---|---:|---:|---:|---:|---:|---|
| Capital One full-stack (2) | 76 / 76 | 46→46, 47→47 | 58→60→61, 61→63→65 | 77 %, 75 % | 0 → 0 | Evidence limited |
| Capital One data scientist | 75 | 48→52 | 65→69→69 | 75 % | 0 → 0 | Improvement required |
| AlayaCare full-stack | 89 | 29→37 | 42→46→50 | 80 % | 0 → 0 | Mandatory missing |
| Affirm backend (2) | 86 | 41→41 | 52→52→52 | 79 % | 2 → 1 | Mandatory missing |
| Kepler systems eng. (2) | 97 | 32→32, 36→36 | 48→48→48 | 67 %, 75 % | 4 → 2/3 | Mandatory missing |
| Rivian–VW data eng. (2) | 80 / 78 | 44→44, 41→41 | 49→49→54 | 90 %, 84 % | 0 → 0 | Evidence limited / Improvement required |
| **Mean (10)** | **84** | **40.5 → 41.7** | **52.4 → 53.6 → 55.3** | **78 %** | **1.2 → 0.7** | — |

\* Proposals are simulated in memory and never written. The stored interpretations predate the new evidence, so this column is a **lower bound**. The audit's estimate of 64–73 % for software jobs needs the held re-analysis and rescoring (§6).

- **Deterministic ATS:** 10/10 at 75 % or above, 6/10 at 80 % or above.
- **The gate today would:**
  - plan corrections for 6 résumés;
  - cut omitted mandatory requirements from 12 to 7;
  - change nothing in Résumé Studio unless the gate is switched on.
- **HM:** stored mean 72.4. The planner median is 3.7 s.
- **Why Affirm shows 86 here and 96 on Dec 12:** both scores come from the same deterministic rubric. Here it is recomputed from the stored page because older reviews didn't store it; the newest Affirm résumé has a different page.
- **GDMSI:** still blocked. Production has no stored interpretation or résumé for it, and producing one needs 1 call (~18k input / 5k output tokens).

## 5. Tests

| Check | Result |
|---|---|
| Type check | clean |
| Lint | 0 errors (10 old warnings in untouched scripts) |
| Unit (`npm test`) | **1,787 / 1,787** passed |
| DB (`npm run test:db`) | **421 passed, 5 skipped** (the same 5 pre-existing environment skips), 0 failed |

**New or changed tests:**
- `resume-quality.test.ts` (31): deterministic ATS thresholds and fallback, omissions, statuses, evidence-limited, mandatory-first planning, ATS floor, acceptance and loop termination.
- `qualification-v3.test.ts` (23, including 6 backstop tests): keyword stuffing, skills list only, record without page, C vs C++, transferable credit.
- `taxonomy-audit.test.ts` (18): exact, hierarchical, transferable and unsupported equivalences.
- `evidence-proposals.test.ts` (4) and `evidence-proposals.db.test.ts` (4): dry run writes nothing, needs_review only, team ownership, evidence hash unchanged, idempotency, rejected proposals untouched, bad manifest rejected atomically.
- `quick-apply.test.ts`: labels.

## 6. Held until you review: token budget

| Step | Calls | Tokens (est.) |
|---|---:|---|
| Re-analyse linked repositories after approving proposals | 12–15 | ~300k in / 50k out |
| Re-interpret and rescore the 7 jobs | 7 | ~130k in / 35k out |
| GDMSI interpretation | 1 | ~18k in / 5k out |
| Live HM acceptance run (gate `optimize`) | ≤ 8 | ≤ 160k in / 16k out |

## 7. Owner decisions

1. Review the proposals (the private manifest lists each one with its question). Then run `npx tsx --env-file=<env> scripts/evidence/github-proposals.ts --apply` and approve or reject each one on `/evidence`.
2. Create the ENSF 519 project entry so its proposal can attach.
3. Approve the held budgets in §6. Rescoring only makes sense after step 1.
4. Gate rollout: `PROREZ_RESUME_QUALITY_GATE=report` for a week (0 calls), then `optimize` after the live HM run.

## Rollback
Unset `PROREZ_RESUME_QUALITY_GATE`. To restore the previous qualification scores exactly, point `QUALIFICATION_RUBRIC` back to `QUALIFICATION_RUBRIC_V3` in `lib/intelligence/config.ts`; stored v3 reviews keep their rubric id. Proposals are `needs_review` contributions and can be rejected on `/evidence`.
