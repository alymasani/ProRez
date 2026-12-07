# M17: Professional Experience Intelligence (audit and proposal)

Status: **diagnostic and proposal only.** No generation, scoring, prompt, guard or data change was made. Read-only queries ran against production (resume artifact, master record) and the code was read; nothing was written. Review this before any implementation.

Subject résumé: the Affirm "Software Engineer I, Backend" version produced 2026-12-06 (`res-cd9eb175…`, source `ai_proposal`, one page, default M14B composer).

## 1. What the résumé shows

| Section | Bullets | Avg chars | Range | Content type |
|---|---|---|---|---|
| Professional experience (ATCO, SOAR, Alternative Agency) | 7 | 90 | 60–143 | tool use and activity ("Built a Flask backend…", "Segmented website visitors with K-means clustering in Python") |
| Projects (WeSave, Cinema app, Fridge app, Eleet) | 10 | 102 | 60–159 | mechanism and design ("dependency injection and Adapter, Strategy, and State patterns", "caps giving at 2% … serves recipients from a queue") |

ATCO (May 2025 to Aug 2026, about 16 months) gets 2 bullets, Alternative Agency 2, SOAR 3 (all three chosen are the weaker ones). The two ATCO bullets are the two with the most explicit numbers.

## 2. Findings, ranked by how much they explain

**F1. The master record is the main cause (confirmed).** Production holds condensed bullets, and the missing detail is documented as missing:
- Production employment bullets: 15 bullets, average 91 characters, 12 of 15 carry an "Evidence to add" note. Your master file's own experience bullets average 160 characters (projects 140). The production text is a condensed copy of the file; mechanism, scale and decisions were cut or never captured.
- ATCO has 3 bullets in production (the SharePoint-administration bullet from your file is absent); 1 is flagged, so 2 are usable. The two usable ones have no mechanism at all: the file itself says "Evidence to add: what caused the memory and runtime cost and what you changed". The best project bullets (Eleet, WeSave) already state mechanism and pattern.
- Result: the writer has nothing technical to write about for ATCO beyond the numbers.

**F2. Verification flags remove the strongest professional evidence (confirmed).** Of SOAR's 9 production bullets, the three most substantial (Unscented Kalman Filter, embedded apogee predictor, real-time visualizations) are `needs_verification`, so the guard and prompts keep them out ("evidence marked [verify] … prefer other evidence"). The résumé therefore shows the Flask, simulation-pipeline and calibration bullets instead. ATCO's dashboard bullet is blocked the same way. This is an owner decision (Group B of `OWNER_REVIEW.md`), not a model limitation.

**F3. The fact guard forbids the inference you now want (confirmed, design-level).** `lib/studio/facts.ts`:
- Every number in a bullet must appear in the cited source text. A derived figure ("about 8x faster", "4–5x less memory") is blocked unless it is in the evidence (`unsupported_number`). Your file marks those ratios "derived", but the production bullets dropped the alt line.
- Any skill or concept the records do not state is a blocking `uncertain_claim` or `unsupported_skill` ("workflow orchestration", "ETL", "performance optimization" count if the taxonomy recognises them and the records do not name or semantically satisfy them).
- Both guards are right for facts. They cannot distinguish "reasonable professional framing of a stated fact" from "invented detail"; the only legal strategy for the writer is near-verbatim restatement. That is what the résumé shows.

**F4. Writer prompts discourage interpretation (confirmed).** M14B: "specific engineering contribution … with ownership exactly as the evidence states it". M15 writer: "Never add a technology, method, scale … the unit does not state", "Tailor emphasis, not facts". Neither prompt asks the writer to explain engineering significance, combine related stories across bullets with a design narrative, or state a hypothesis for the owner to confirm. Both describe their input as facts to copy; the project bullets read better because the facts themselves are richer.

**F5. Quality scoring cannot reward enrichment (confirmed, M15 path).** `lib/composition/quality.ts`: technical depth is anchored on named technologies and methods in the text, and a model's rating is capped at the deterministic proxy plus 1 (`ai_capped`). A bullet about "Power Automate workflows" scores as tool use. `professionalContext` is only 10% of quality. So even a well-written ATCO bullet cannot score above what its literal words support.

**F6. Technology-only relevance disadvantages low-code and analytics work (confirmed, same cause as the M16J note).** For a backend posting (Python, Go, SQL, Flask, Spring), ATCO's Power Apps, Power Automate and SharePoint score little against requirements, while WeSave (Flask, Firestore), the Cinema app (Spring Boot, JPA, MySQL) and Fridge (Node, Postgres) match by name. Relevance comes from technology and wording, so the project bullets win space. Capability-level relevance (data processing, workflow performance, system integration, ownership of a production application) is not matched.

**F7. Composition has no notion of entry type or significance (confirmed).** `lib/composition/compose.ts` and `scoring.ts` treat experience and projects symmetrically. Page allocation follows marginal objective gain per unit of space; the only per-entry terms are a fragment penalty for an entry with exactly one bullet and a +1.5 bonus per "preferred" entry (owner preference). Duration, employer, seniority and "this was a paid role" never enter F. The M14B prompt does say "a substantial, relevant role deserves more bullets than a minor one", but a model following it has only 2 usable ATCO bullets to place.

**F8. No GitHub-backed evidence (confirmed, not a cause of the disparity).** Professional work has no repositories and does not need them. M16 evidence can still carry owner-confirmed structured detail for legacy bullets (the `correct` and `add_context` actions), and that is the right place to persist confirmed professional context, but production has **0 contributions**: the migration was just applied and the legacy-linked rows have not been created (the importer does not call the backfill; see M16J notes). This must be run before owner enrichment can be saved.

**Not a cause:** bullet candidate limits (M15 allows up to 60 candidates and 6 bullets per entry package; the résumé is limited by evidence, not by those caps), and the page budget (one page, filled).

## 3. Case studies (what the facts in your master file support)

Drafts below use only the facts in your file. `[CONFIRM: …]` marks a detail that would strengthen the bullet if you can supply it; the bullet stands without it. Nothing is added as fact.

**ATCO Software Developer Intern (about 16 months).** Now: 2 bullets. Supportable: 4.
1. Re-engineered Power Automate workflows, cutting memory consumption from 2–3 GB to under 600 MB (about 4–5x) and processing time from about 2 minutes to 15 seconds (about 8x) [CONFIRM: what caused the cost and what changed: batching, filtering at source, removing nested loops].
2. Delivered a production Power Apps solution in 3 weeks, orchestrating team processes through recursive Power Automate workflows [CONFIRM: process replaced, users, hours saved].
3. Administered 11–12 SharePoint sites and built 7–8 more, serving 50 to over 200 users per site, governing permissions and document libraries and exposing SharePoint lists as the data source for Power Apps, Power Automate and Power BI. (All figures are your "Confirmed" line; bullet missing from production.)
4. Built lifecycle tracking and Power BI dashboards over item histories, costs, turnaround times and deliverable volumes, and delivered a cross-team dashboard in 2 days [CONFIRM what "2 weeks" compares against; **blocked until verified**].
The ratios in 1 are derived from stated figures and are labelled "about" (allowed under the proposal in section 4, blocked today by F3).

**SOAR Avionics Software Engineer (Oct. 2023 to present).** Now: 3 bullets, none the strongest. Supportable: 4 to 5 once flagged items are verified.
- Developed and tuned an Unscented Kalman Filter estimating rocket altitude, velocity and acceleration from flight sensor data and predicting apogee ahead of peak altitude to support recovery decisions [CONFIRM platform, error, update rate, test method].
- Re-architected the embedded apogee predictor for an STM32H7 running FreeRTOS, replacing a roughly 270 KB heap-based search structure with a scenario-matching approach sized for the 64 KB RTOS heap [CONFIRM measured footprint, bench/HIL/flight].
- Combine the ADC/AFE SPI drivers, load-cell calibration backend (Flask, state machine) and Python sensor calibration into one "sensor acquisition and calibration chain" story where the facts allow.
- Team result (1st, 2024 Spaceport America Cup) is better as an Award line than a bullet.

**Alternative Agency Data Analytics Intern (Jul. to Sep. 2024).** Now: 2 bullets. Supportable: 2 to 3, and the employer/dates are unconfirmed.
- Segmented Nissan South Africa website visitors with K-means clustering in Python to identify behavioural trends for targeted marketing [CONFIRM segments, dataset size, features].
- Built dynamic Power BI reports on Adobe Analytics data to support data-driven decisions.
- Market analysis of Ford in Saudi Arabia with growth proposals.
The 15% / 25% figures in your file conflict and must not be used.

Honest ceiling: ATCO and Alternative Agency will not read as deep backend engineering, because the stated work is low-code and analytics. The achievable goal is bullets as specific and defensible as the project bullets, not bullets that imitate backend depth.

## 4. Proposed Professional Experience Intelligence pipeline

Principle: the owner's master record is the factual source; the writer is allowed to **interpret and frame**, never to **assert unstated specifics**; anything it wants to assert but cannot support becomes a question.

**P1. Three inference levels, enforced by the guard, not just the prompt.**
- *L0 restatement:* only stated facts. Always allowed.
- *L1 framing (allowed, new):* language entailed by the facts: a domain label for what a stated action is (Power Automate workflow memory and runtime reduction = workflow performance optimization), derived metrics computed from stated numbers and labelled approximate (ratios, differences), merging related bullets of one entry, restating scope in the posting's terminology where the records support the concept. Guard change: add a `derived_number` check (computed from cited numbers, same unit, "about" required) and a `framing_concept` allowance for concepts in a curated entailment table (e.g. Power Automate flow plus runtime metric to "performance optimization"), instead of blocking them as unsupported.
- *L2 specifics (never without confirmation):* mechanism (how), technology not named, scale (users, volume), business value (hours saved, cost), team size, production deployment. Guard stays strict.

**P2. Draft-then-ask.** For each professional entry the writer produces, in one call: (a) the best L0/L1 bullets, and (b) up to three ambitious variants whose L2 gaps are marked as structured `confirm` slots (e.g. `mechanism`, `scale`, `outcome`). Only (a) can enter a résumé. Variants and questions go to a review queue, never to a document.

**P3. Persist confirmed context.** Owner answers are stored through the existing M16 `correct` / `add_context` actions on the legacy-linked contribution (structured fields: mechanism, scale, outcome, validation, limitations), which M16I already projects into retrieval, the writer prompt and the guard corpus. Prerequisite: run the legacy backfill in production (0 contributions now) and add a question prompt in the Studio. Confirmed context is reused by every later generation, so the owner is asked once.

**P4. Evidence sufficiency per entry.** Compute, per professional entry, how many distinct supportable accomplishments exist and what details are missing, and surface it ("ATCO: 4 supportable, 2 questions would strengthen 2"). This drives the questions and the allocation below; it never creates bullets.

**P5. Writer prompt for professional entries.** A separate prompt from the project one: explain engineering significance and the decision or constraint the stated numbers imply, name the platform and the technical object, tailor terminology to the posting, state ownership exactly as recorded, offer 2 to 3 formulations per accomplishment (compact, standard, detailed, plus a merged one). Same TRUTH_RULES for L2.

**P6. Quality scoring.** Replace the "cap = proxy + 1" rule for professional entries with a cap that credits framed significance when the framing passes the L1 guard, and weight `professionalContext` and `impact` higher for employment. Calibrate against the human ratings used in the M16J rubric rather than choosing constants now.

## 5. Experience prioritisation (audit and proposal)

Finding: nothing in the objective distinguishes a 16-month paid internship from a weekend project (F7). Proposal, as soft and adaptive preferences, not quotas:
- **Entry significance prior** computed from the record: employment kind, duration (ATCO about 16 months, SOAR about 26), requirement relevance greater than zero, and verified evidence count. It scales the marginal value of an entry's first additional bullets (diminishing), so relevant professional entries tend to receive 3 to 4 bullets (major internships), 2 to 4 (substantial team experience) and 1 to 3 (short internships), and fewer, deeper projects. The bands are priors on the objective, tunable by sweep; the search may go below or above them.
- **Projects can win** when their evidence beats the professional entry on the existing objective by more than the prior.
- **No manufacturing:** the prior applies only to candidates that exist and pass the guard. Sparse entries stay short (Alternative Agency).
- **Relevance:** add capability-level matching as scoped in M17 (workflow performance, data processing, system integration) so low-code professional work earns relevance for backend roles where it genuinely applies.
- Diagnostics: report per-entry bullets, space share and the reason an entry received fewer bullets than its band (no evidence, guard, relevance, or space).

## 6. Evaluation plan

Compare the **professional section** and the **projects section independently** on the same job, blind, per bullet and per section. Criteria (1 to 5): technical depth, specificity, engineering judgment, impact, writing quality, relevance, factual defensibility (a hard gate: every claim true of the owner). Case studies: ATCO, SOAR, Alternative Agency. Arms: today's output; L1 framing only (no questions); L1 plus owner-confirmed context. Success: professional bullets rated at least as high as project bullets on depth, specificity and impact **where the underlying experience supports it**, with zero defensibility failures. Report bullets per entry and the reasons for shortfalls. Reuse the M16J packet/leak-check tooling (`lib/benchmark/m16j.ts`).

## 7. Requirement text for M17A, M17C, M17D and M17E

No M17 plan documents exist yet; copy this block into each when they are written.

> **Professional Experience Intelligence.** Professional experience must be as compelling and technically informative as projects where the experience supports it. Use the owner's master résumé as the primary factual source; no repository is required. Permit stronger professional framing and reasonable technical inference (L1) and derived metrics from stated measurements; never invent implementations, technologies, metrics, responsibilities or production scale (L2). Propose ambitious drafts and mark the details needing owner confirmation; persist confirmed context in the Master Profile. Audit adaptive page allocation for relevant professional experience (about 3 to 4 bullets for major internships, 2 to 4 for substantial team roles, 1 to 3 for short internships, fewer deeper projects) without rigid counts or manufactured accomplishments. Evaluate the professional and project sections independently (ATCO, SOAR, Alternative Agency).

Suggested mapping (adjust to the real milestone definitions): A, evidence model and questions (P3, P4, backfill); C, writer and guard (P1, P2, P5); D, scoring and composition (P6, section 5); E, evaluation (section 6).

## 8. Decisions and prerequisites for you

1. Review this diagnostic. Nothing is implemented.
2. Owner verification of SOAR and ATCO flagged bullets (`OWNER_REVIEW.md` Group B) already removes the largest single cause (F2) and costs no code.
3. Approve running the legacy backfill in production so confirmed context can be stored (0 contributions today).
4. Decide the inference policy: is "L1 framing plus derived approximate metrics" the right line, and which concept entailments (section 4, P1) are acceptable?
5. Answer the `[CONFIRM]` details that matter most (ATCO mechanism, scale, outcome) when you are ready.

## Addendum (2026-12-06): decisions recorded
Accepted. The three inference levels in section 4 became four, as approved: (1) direct factual evidence; (2) professional interpretation, reasonable technical implications and mathematically derived metrics; (3) plausible factual expansion requiring owner confirmation; (4) fabricated or contradicted claims. Levels 1 and 2 are automatic; level 3 produces ambitious drafts with explicit confirmation slots; level 4 stays blocked. Owner-provided internship experience is legitimate evidence without GitHub. Implementation plan: `M17_PLAN.md` (M17B to M17E); reconciliation: `RECONCILIATION.md`; scoring and priors: `M17A_AUDIT.md` section 11; backfill: `PRODUCTION_BACKFILL_PREP.md`; owner questions: `OWNER_REVIEW_SOAR_ATCO.md`.
