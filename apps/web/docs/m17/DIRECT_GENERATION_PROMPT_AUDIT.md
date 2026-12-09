# Direct generation: prompt audit, revised instructions and remaining validation (M17, 2026-12-07)

No model call, no production change, nothing activated or deleted.

**Direction.** M15 composition intelligence is **frozen**: code and artifacts are preserved, and there is no further
development unless later evidence shows a specific component is needed. The development direction is the M14B
direct-generation pathway with M16 evidence. Complementary-capability scoring and the lean-merge experiment stay paused.

## 1. Prompt audit

**What the model received** in the approved run (request `a82e6fe3789ab29e`, rebuilt byte-for-byte):
- `FRESH_GENERATE_SYSTEM`, which embeds `TRUTH_RULES`;
- the `resume-writer` skill, appended with "where it conflicts with the rules above, the rules win";
- the evidence;
- a deterministic `<job_requirements>` digest;
- the full `<job_posting>`;
- `<document_constraints>` (38 bullet lines, 121 characters per line);
- the task list.

There were no owner style preferences: the record has none.

**How to tell a prompt deficiency from sampling.** A (legacy evidence, with code plan) and C (M16 evidence, no plan) are
two independent generations from the same instruction family. A pattern present in both, and traceable to explicit text,
is treated as a prompt deficiency. A choice present in only one is treated as plausible sampling variation.

| # | Concern | Source text | Observed | Classification |
|---|---|---|---|---|
| D1 | Excessively literal tailoring | Skill: "which accomplishments prove a must-have? **Rank by that, then by strength of outcome**, then by recency". v1 system step 2 selects projects that "strengthen the case for this role" | C: "APIs, payments, testing" narrative. UKF, the embedded predictor re-architecture and the million-point pipeline were omitted. **A omitted them too** | **Prompt deficiency.** Strength is only a tie-breaker; transferable significance is never named |
| D2 | Projects favoured over stronger professional work | Skill: "2–3 projects with 2–3 bullets each" (a de facto quota). Nothing weighs a project against stronger employment work | WeSave 3 and Cinema 3 bullets in **both A and C**, while SOAR got 3 | **Prompt deficiency** (quota language) |
| D3 | Loss of technical mechanisms | Skill: "**One line is ideal** (about 110 characters)". The system says to use a second line for depth, so the two conflict | C averages 19.6 words per bullet (B 24.5); A 14.8 | **Prompt deficiency** (conflicting length guidance) |
| D4 | Mechanism without its accomplishment | No consolidation guidance anywhere | C: "Implemented on-demand retrieval of x/y measurements…", the chunking mechanism without the million-point static-fire pipeline it served | **Prompt deficiency** |
| D5 | Inadequate preservation of supported metrics | The rules only say "copy exactly" and "only include a result the evidence states"; nothing asks to *keep* metrics | C 0.47 numbers per bullet (B 0.93): "50 to 200+ users" and "one million measurement points" were lost with their bullets | **Partly prompt** (no retention instruction), **partly a consequence of D1** |
| D6 | Insufficient candidate differentiation | No instruction mentions distinctive or exceptional work | No distinctive engineering on C's page | **Prompt deficiency** |
| D7 | A misleading deterministic input | `<job_requirements>`: "MANDATORY: (none stated) / PREFERRED: (none stated)", two responsibilities, and hardcoded per-family "domain expectations" | The model ignored it for gaps (it read the posting), but it frames the role narrowly. A misclassified role family would mislead embedded or ML roles | **Input defect:** the same deterministic interpreter that saturated ATS-1 |
| D8 | Overly conservative writing | Truth rules | Not observed: C's bullets are confident and its gaps honest | **Not a deficiency.** Keep the truth rules unchanged |
| D9 | Unnecessary keyword repetition | Skill and system | Not observed (C's skills are targeted) | Not a deficiency |
| — | Exactly which third project (WeSave vs Fridge), the ATCO lifecycle bullet, skills grouping | — | Present in one sample only | **Sampling** (unresolved without more calls) |

## 2. Revised direct-generation instructions (prepared; not the default)

The new instructions are `FRESH_GENERATE_SYSTEM_V2` (`resume-fresh-v2`) in `lib/intelligence/fresh-generation.ts`. They
are selected only by the benchmark switch `direct.prompt: "v2"`, which also omits the deterministic requirements digest.
The truth rules, the output schema, validation, the fact guard and the skill (for wording and style) are unchanged.
The system text states that its selection and length guidance supersedes the skill's counts and one-line preference. No
employer, project or accomplishment is named; a unit test asserts this.

| Principle you asked for | Where v2 expresses it |
|---|---|
| 1. Understand the employer's engineering expectations | Step 1: what the team builds, the problems it owns, seniority, and the constraints that matter. Responsibilities are work, not keywords |
| 2. Strongest direct evidence of suitability | Steps 2–3: direct relevance; lead with the strongest suitability evidence |
| 3. Transferable engineering significance | Step 2: a separate question, with examples of capabilities rather than domains |
| 4. Preserve distinctive accomplishments that strengthen the case | Step 3, with the guard "complexity alone is not a reason" |
| 5. Allocate by relevance, responsibility and strength | Step 4: no quotas; projects earn space for what experience does not prove |
| 6. Consolidate complementary mechanisms | Step 5: one bullet citing every source; never a mechanism without its accomplishment |
| 7. Retain supported metrics | Step 6: keep mechanisms, scale or constraints and metrics; cut generic words first |
| 8. A cohesive document | Step 3: "one cohesive case, not a list of individually tailored bullets" |
| 9. Use the page intelligently | Step 7: 90–97% with substance, using the measured budget; never pad |
| 10. No unsupported claims or keyword repetition | Truth rules unchanged; steps 9–10 |

**Default unchanged.** The default request still reproduces the approved run's hash `a82e6fe3789ab29e`. The v2 request on
the same inputs is `50ac0a88756e6711` (+816 characters).

**Not a scoring engine.** These are instructions only: nothing is enforced by code beyond the existing truth, provenance
and layout checks.

## 3. Infrastructure to keep, and Studio persistence

**Kept unchanged:**
- M16 structured evidence and GitHub contribution intelligence;
- the owner master record;
- provenance and alias validation;
- the fact guard and protected fields;
- structured-output validation;
- renderer measurement and layout fitting;
- versioning and caching (`document_checks` `intel:<kind>:<key>`);
- benchmark journaling and the ledger.

**What the real Studio path does today** (`lib/intelligence/tasks.ts`, `fresh_generate`):
- **Always calls the contextual ATS interpretation first** (`ensureAtsContext`), unless it is cached. On Affirm that cost
  about 18.5k in / 4.6k out / 88 s. Direct generation does not need it: it feeds only the code plan and the ATS report.
- Calls the generator.
- Persists the version plus a `document_checks` row with the strategy, gaps, usage and inputs.
- **Schedules a follow-up alignment review.** A's 19.9k in / 5.2k out / 89 s "alignment" record is that call.

A real Studio generation is therefore up to three calls, where the benchmark made one.

**What is missing for the benchmark's persistence guarantees.** No new workflow engine is needed:
1. **Persist the raw response at receipt.**
   - Write the provider's raw output and the request hash to a `document_checks` row (`intel:generation:<requestHash>`;
     the `generation` kind already exists).
   - Write it before assembly or validation, so a crash, invalid output or failed render never discards a paid response.
   - Same table and no schema change: the bank store (`dbBankStore`) already persists M15 writer output this way.
2. **Replay before calling.**
   - On a retry of the same task, look up that row by request hash and reuse it. This is the `journaledStep` logic from
     `lib/benchmark/m16j.ts`, moved to `lib/intelligence`.
   - Only new inputs pay for a new call.
3. **Record the prompt version and request hash** in the result row: `promptVersion` is recorded, the hash is not.
4. **Optional calls become explicit.** *(Superseded 2026-12-08 for the review: critique runs automatically after generation; see `STUDIO_GENERATE_AND_CRITIQUE_PLAN.md`. The no-ATS-call-before-generation part stands.)*
   - On the direct path, the ATS interpretation runs only when the ATS report is requested.
   - The follow-up review is an owner-visible, budgeted step, not an automatic one.
5. **Budget enforcement.** The Studio records usage but enforces no per-task ceilings. A per-task attempt and token
   ceiling, reusing the `RunLedger` rules, prevents silent repeats.

These are small changes to existing modules, for a later approved milestone.

## 4. Evidence completeness: 68 accomplishments, 41 eligible

There are 68 accomplishments: 2 are education records and 66 are units. 41 are eligible; the 25 exclusions are:

| Class | Units | Entries | Why excluded today | Assessment |
|---|---|---|---|---|
| **Missing optional detail** | 3 | DevOps Final Project (1), Retro Gaming Console (2): "Dates: Date to confirm" | An entry note with "to confirm" excludes all its verified accomplishments | **Overly restrictive.** A missing date is not a factual uncertainty about the work; the entry can render without dates |
| **Material attribution uncertainty** (team work, personal scope unconfirmed) | 19 | Boardly (5), ParaGuardian (3), Urbanlytics (3), MoneyMoves (3), Student Mental Health (3), Stock Market Analyzer (2) | Entry note: "personal scope / team or solo / role to confirm" | **Genuine uncertainty about attribution**, not about the facts. Excluding them is the safe default. A defensible alternative policy is to include them as team-attributed evidence ("with a capstone team…"), never as sole ownership or leadership. That is a policy choice for you, not a new verification question |
| **Genuine factual uncertainty** (accomplishment `needs_verification`) | 3 | Eleet "Designing focus modes…" (in-progress design, `[verify]`); SOAR "1st at the 2024 Spaceport America Cup" (team result); SOAR "data-analysis tooling with server-based file storage…" | Unverified | **Keep excluded** unless you verify them in the record yourself. The tooling unit is probably superseded by the verified static-fire and data-access units |
| **Superseded information** | (education, not counted above) | "Expected May 2027 \| GPA 3.6 \| Dean's List" | `needs_verification` | **Superseded:** the record's education dates say Jan. 2028 |
| Archived | 0 | — | — | — |

**Why this matters for cross-role validation.** The attribution-flagged entries hold most of the embedded and ML evidence:
- ParaGuardian's FreeRTOS sensor pipeline on an STM32H7;
- the ML projects (Student Mental Health, Stock Market Analyzer).

Under the strict policy, an embedded or ML posting would be tested against evidence that structurally underrepresents the
candidate. The eligibility policy must be chosen **before** the validation runs (section 5). The owner record stays the
factual source either way.

## 5. Minimum remaining validation plan (no calls authorized yet)

**Order:**
1. Your blind review of `report/blind/` (Affirm A/B/C).
2. Validation across roles.
3. Studio integration.

**Postings.** The repository's M12 postings are synthetic, and the local database has no others. Two **real** postings are
needed, one embedded/firmware and one ML or data-engineering. Either you supply the text, or you approve a read-only
export from production `job_postings`.

**The runs:**

| Run | Posting | Prompt | Calls | Purpose |
|---|---|---|---|---|
| V1 | Affirm (backend) | v2 | 1 | Does v2 fix D1–D6 on the same inputs? Compared against the existing v1 C, with no other change |
| V2 | Real embedded posting | v2 | 1 | Does direct generation adapt: SOAR flight software and embedded work leading, ATCO framed as transferable? |
| V3 | Real ML/data posting | v2 | 1 | Same question for data and ML evidence |
| (optional) V4, V5 | Embedded, ML | v1 | +2 | Only if V1 is ambiguous: separates the prompt effect from the role effect |

**Configuration for every run:**
- the approved direct configuration: whole eligible record, no plan, no relevance labels, no ATS call, no repair, retry,
  fallback or critique;
- one attempt per run;
- journaled, with the raw output preserved;
- blind packets.

**Budget to request:** 3 calls, each ≤30k in and ≤10k out; about 60k in and 12–15k out expected in total (the Affirm run
used 19.5k / 3.8k). The two optional runs would add the same per call.

**Review:**
- a blind owner ranking per posting, using the M16J rubric;
- fact-guard findings;
- page and fill;
- whether the opening entries and the differentiating accomplishments suit the role.

Composite ATS scores are not used (shown saturated). No M15 runs.

**Decision before running:** the eligibility policy (section 4). Options:
- **strict (today):** 41 units;
- **strict plus dated-only:** 44 units;
- **plus team-attributed:** 63 units, with a team-framing rule.

**Script.** `scripts/affirm-direct.ts` needs only a posting-file argument and the `prompt` switch for these runs. This
small change goes into the plan once the postings exist.

## 6. Remaining acceptance (not claimed)

- Independent (owner) review of the generated documents: pending.
- Direct-generation quality across job families: section 5.
- Reliable Resume Studio integration: section 3.
- End-to-end generation, editing, critique and export tests on the direct path: the DB e2e suite covers M16, not this
  path. It needs a scripted-provider e2e.

**Not production-ready.** The direct path is validated on one Affirm sample only, and nothing is activated.

## 7. Changes in this step

| File | Change |
|---|---|
| `lib/intelligence/fresh-generation.ts` | `FRESH_GENERATE_SYSTEM_V2` / `resume-fresh-v2`; `freshGeneratePrompt({ requirementsDigest: false })`; `direct.prompt: "v2"`. The default path is unchanged (hash-verified) |
| `lib/intelligence/fresh-v2.test.ts` | 3 tests: neutrality, principles, digest omission, default unchanged |

Unit tests: 1,097 pass; tsc and eslint clean.
