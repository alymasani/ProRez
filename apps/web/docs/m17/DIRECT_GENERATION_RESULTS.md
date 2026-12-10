# Direct-generation experiment: results (Affirm, 2026-12-07)

The approved plan `5d875e0489ae8bc3` was executed with one provider attempt. No ATS interpretation, repair, retry, fallback
or critique call was made. Production was not touched and nothing was deleted. No further model calls were made.

Run directory: `docs/m16/m16j/private/affirm/runs/2026-12-07T06-03-52-725Z/direct/2026-12-07T18-54-36-107Z/`

## 1. Documents (review these first)

| Deliverable | Path (under the run directory) |
|---|---|
| Blind packet: three one-page résumés, one template, random labels X/Y/Z, PDF + plain text, review instructions | `report/blind/` |
| Blind key (open only after ranking) | `report/blind-key.json` |
| Named copies: A (M14B stored), B lean corrected, B full corrected (reference), C direct; PDF + plain text | `comparison/` |
| Raw direct-generation output, exactly as journaled (before assembly and fit), and a readable rendering | `report/raw-output.json`, `report/raw-output.md`; journal `responses/` |
| Delivered C document | `arms/C/resume.pdf`, `resume.md`, `content.json` |
| Fact-guard findings, and selected and omitted entries, accomplishments and skills for every document | `report/selection-and-findings.json` |
| Tokens, latency, fit record, evidence exposure | `report/cost-and-fit.json`, `attempts.json`, `arms/C/result.json` |

**Layout fitting removed nothing.** The model wrote 15 bullets, assembly kept 15, and the deterministic fit dropped 0
(the first render was one page, fill 0.941). The delivered document is the raw output with the protected header and
education assembled from the record.

## 2. Measurements

| | A: M14B stored | B: corrected M15/M16 lean | C: direct Sol, M16 |
|---|---|---|---|
| Model calls | 1 generation (+1 separate ATS alignment) | 2 (ATS interpretation + lean writer) | **1** |
| Input / output tokens | 17,467 / 4,072 (alignment 19,874 / 5,182) | 35,652 / 8,588 | **19,495 / 3,789** (1,034 reasoning) |
| Model latency | 64.1 s (+88.9 s alignment) | 88.4 s + 78.9 s = 167.3 s | **57.6 s** |
| Post-call code | not recorded | ≈7.3 s (bank, scoring, search, layout, render) | ≈1.3 s (assembly, validation, guard, render) |
| Pages / fill | 1 / 0.935 | 1 / 0.990 | 1 / 0.941 |
| Bullets (entries) | 17 (7 entries) | 14 (4 entries) | 15 (5 entries) |
| Words / technologies / numbers per bullet | 14.8 / 1.76 / 0.53 | 24.5 / 2.07 / 0.93 | 19.6 / 1.33 / 0.47 |
| Skills shown | 16 | 16 | 15 |
| Fact-guard blocking findings (current record) | 5 (3 date drift, 2 React/React Native attribution) | 0 | **0** (no warnings either) |
| ATS-1 | 96 | 96 | 96 (saturated; not informative) |

**Entries.**
- **A:** ATCO 2, SOAR 3, Data Analytics Intern 2, WeSave 3, Cinema 3, Fridge 2, Eleet 2.
- **B:** SOAR 5, ATCO 4, Cinema 2, Fridge 3.
- **C:** ATCO 4, SOAR 3, WeSave 3, Cinema 3, Fridge 2.

**Accomplishments: what C's model chose that B did not:**
- ATCO version-history lifecycle reconstruction, and the two-way file-transfer logic;
- SOAR on-demand chunked x/y retrieval;
- all three WeSave bullets (Flask REST API, Salt Edge, donation cap);
- Cinema CORS/CSP and the current-user endpoint;
- a skills section with REST APIs, Unit testing and Firestore.

**What C omitted that B kept or that is strong in the record:**
- SOAR UKF/apogee;
- the embedded apogee-predictor re-architecture (heap removal on STM32H7);
- the static-fire million-point pipeline;
- flight-sensor calibration;
- the LabJack acquisition tool;
- ATCO SharePoint (50–200+ users) and Power BI.

**C's stated strategy** (raw output): "Pair ATCO internship evidence of production workflow delivery and measured
performance improvements with Python backend development, financial-data integration, payment flows, and backend testing."
- It excluded Eleet: "in-progress desktop app".
- It excluded the analytics internship: "adds Python only".
- It reported three gaps honestly: residence, backend at scale, code review.

**Evidence exposure.**
- **C** saw all **41** eligible accomplishments, with M15's eligibility policy applied (verified, not archived, entry not
  "to confirm").
- **B's writer** saw **40** of the same 41. The retrieval bound excluded "Unit tests with JUnit and Hamcrest" (utility 0).
  C did not use that unit either.
- **A** saw the legacy evidence through the job-ranked pack, which included entries now excluded as "to confirm".

No Affirm-specific selection instructions were given. The prompt is the unchanged M14B system and task text, the full
posting, and the evidence; it has no plan, no relevance labels and no ATS interpretation.

## 3. Assessment (after the documents; one sample per arm)

**Efficiency.** Direct generation wins clearly:
- one call instead of two;
- 45% fewer input tokens and 56% fewer output tokens;
- about 59 s of model time instead of 167 s;
- the whole M15 bank, scoring and search stack removed from the path;
- zero fact-guard findings with the same validation.

**Quality.** It is not equal, as measured here.
- **What C reads like:** a competent generic backend-intern résumé. It is literal about "backend":
  - its strategy explicitly chose APIs, payments and testing;
  - it gave a hackathon project (WeSave) three bullets;
  - it gave Cinema three.
- **What C dropped:** the record's most technically significant engineering: UKF/apogee, the embedded predictor
  re-architecture and the million-point static-fire pipeline.
- **The numbers:** it carries about half the quantification of B (0.47 numbers per bullet against 0.93) and fewer
  technologies per bullet (1.33 against 2.07).
- **What it does well:** it is strong on ATCO (4 bullets, including the lifecycle reconstruction that B lacks). Its skills
  section is arguably better targeted than B's (REST APIs and Unit testing instead of C#, SQLite and Power BI).
- **B:** deeper and more quantified, but it spends four bullets on SOAR flight software for a payments-backend role, and
  its skills section carries C# and SQLite.

**Pending.** This is my reading, not the decision. **Your blind ranking of X/Y/Z is the measure the decision rule
depends on.** One sample per arm cannot separate the architecture from sampling variation. Under your revised rule a close
call should go to the simpler architecture, and activation in any case waits for validation across roles and the Studio
workflow.

**If B is judged better: which M15 components would explain it.** These are hypotheses with 0-call tests, not
conclusions:
1. **The writer's technical-depth self-ratings flowing into the quality factor of U (Q·R·Pf).** This is the most likely
   reason B keeps UKF despite its zero requirement relevance (retrieval rank 29). C's model ranked by role relevance and
   dropped it.
   - **Test:** replay B offline with the AI ratings replaced by the heuristic proxy and see whether UKF survives.
2. **The per-unit writing step.** Writing every unit before selecting gives each accomplishment a fully specified
   bullet. C wrote only what it chose, and its bullets are shorter and less quantified.
   - **Test:** compare B's and C's bullets for the units both used.
3. **Layout search.** It accounts for B's higher fill (0.99 against 0.94). C was within the target band and had room for
   one or two more bullets.

The other components (retrieval bound, ATS interpretation, beam search, corroboration, packages) have no demonstrated
contribution to B's strengths in any Affirm artifact.

**What this does not justify:** introducing another architecture, or keeping all of M15 because B may rank higher. The
candidates for retention, if any, are narrow: depth-aware selection (item 1) and measured fill (item 3). Both could be
expressed as an instruction and a deterministic fit around direct generation, which a later approved experiment could
test.

## 4. Owner blind review (2026-12-08)

**Key:** X = B (M15/M16, lean writer, corrected scoring), Y = A (M14B stored), Z = C (direct Sol, M16). The key was opened
after the owner's review.

**Ranking:** X first. Y and Z were both "meh", with Y the weakest, so the inferred order is X > Z > Y (to confirm).

**Owner comments:**
- **X:** good overall. The projects it selected could be better, and SOAR gets too many bullets relative to the rest
  (5 SOAR vs 4 ATCO).
- **Y:** blandly written, with little substance: mostly one-line bullets that explain little. This matches the
  measurement: A averages 14.8 words per bullet, against 24.5 for B and 19.6 for C.
- **Z:** bullet writing mediocre.

**Against the decision rule** ("C ≥ B with 0 fact-guard blocks → direct becomes default"): **C < B, so the rule does not
make direct the default on this evidence.**

The owner's later direction (M15 frozen, Direct V2 as the path) stands. The V1 run (Affirm, Direct V2 prompt) is now the
deciding test: V2 targets B's observed advantages, namely
- depth and length (D3);
- distinctive work such as UKF (D1, D6);
- metric retention (D5);
- no project quotas (D2).

**V1 should be judged against X, not only against Z.**

**Observations to carry into V1's review (not yet confirmed by the owner):**
- X omits WeSave, the payments/fintech project, which is arguably the most Affirm-relevant project. It keeps a weak
  Fridge testing bullet.
- Z also keeps the Fridge testing bullet, loses UKF, and spends a SOAR bullet on the chunking mechanism without its
  static-fire context.

## 5. Cross-role validation: preparation and acceptance standard (2026-12-08; 0 calls)

**Prepared:**
- the expanded eligibility policy (63 units; `lib/intelligence/eligibility.ts`);
- Direct V2.1 (`resume-fresh-v2.1`: the owner's ten principles, plus a wording-only skill so that no count, length or
  selection rule contradicts the system text);
- three postings: Affirm, GDMSI embedded and Rivian–VW data engineering (read-only export from production).

The plan is `docs/m17/CROSS_ROLE_PLAN.md`, hash **`4b4cdf6220aa94b7`**: 3 calls, ≤ 30k in / ≤ 10k out each. **Not run.**

**Acceptance is judged on the rendered PDFs, by owner blind review.** On Affirm, V2 is ranked blind against X (M15 lean)
and Z (Direct v1). V2 must rank first there; "beat and surpass M15 lean" is the owner's standard.

**On every posting:**
- **Selection by role:** content selection differs meaningfully across the three families, chosen by the role's
  engineering expectations, not by the employer's industry.
- **Experience prominence:** ATCO and SOAR get prominence matching their substance, and no single entry crowds out other
  needed proof. On Affirm, SOAR should not take 5 bullets at the expense of other proof.
- **Projects:** each project adds proof the experience does not already give.
- **Bullets:** mechanisms, scale and supported metrics are kept, each bullet states its purpose, and related mechanisms
  are consolidated. No bland one-liners: the "Y" failure.
- **Engineering practice:** testing, debugging, reliability and collaboration evidence is used where supported.
- **Skills:** relevant to the role. Alternatives (e.g. "Python or Kotlin") are handled correctly, and familiarity is
  never written as practice.
- **Facts:** 0 fact-guard blocks, including team attribution: no individual claims on team-attributed work.
- **Page:** one page, no padding.
- **Time:** about one minute per call where feasible.

## 6. Full cross-role architecture validation (2026-12-09; supersedes §5's plan; 0 calls)

§5's 3-call V2-only plan (`4b4cdf6220aa94b7`) was not executed. The owner preferred M15 Lean (X) over Direct V1 (Z) on Affirm, so the question is whether that advantage holds across engineering families. Matrix: Direct V1, Direct V2.1, M15 Lean × Affirm backend, GDMSI embedded, Rivian–VW data/AI = 9 résumés, 12 calls (M15 = ATS interpretation + lean writer). All arms rerun for Affirm on the 63-unit policy; X and Z are kept only as historical references (sealed, never in a packet).

Controls: one master snapshot (hash = run 2), expanded policy with team attribution, full descriptions, Sol Medium, classic template, one page, fact guard, renderer, journal. Each architecture keeps its native selection: Direct sees all 63 units; M15's ATS pack shows 55 (its native cap) and its retrieval filter keeps 40 (recorded per arm with reasons: available / retrieved / filtered / selected).

Blind review: per posting, `report/blind/<posting>/` holds JOB.md, three résumés under random codes and a 10-criterion form (writing, depth, credibility, direct/transferable relevance, accomplishment selection, experience allocation, project selection, skills, page use, factual integrity) plus a ranking. Keys, identities, tokens, latency and inventories are in `report/sealed/`, opened after both reviewers rank. Efficiency is reported separately.

Decision rules: as in the owner's instruction (V2 ≥ Lean consistently → direct; Lean > both consistently → find which components earn their cost; mixed → identify the family differences). One sample per cell: if ambiguous, propose a targeted follow-up, not a new benchmark.

Plan: `CROSS_ROLE_PLAN.md`, approval hash `1e84594d9dda14d1`.


## 7. Cross-role results and closure (2026-12-09)

**Run:**
- Approval hash `1e84594d9dda14d1`, implementation `acb856cddd620674`.
- 12 of 12 calls succeeded, with no retry, repair or fallback.
- 240,360 input and 56,929 output tokens (ceilings 375k and 126k); 16.2 minutes.
- 9 of 9 résumés came out at one page.
- Folder: `private/affirm/cross/2026-12-09T08-44-32-166Z/`. Blind packets are in `report/blind/`; keys, costs and
  inventories in `report/sealed/`; rankings and ratings in `report/rankings/`.

**Independent blind review** (rankings recorded before the keys were opened; ratings out of 10):

| Posting | Direct V1 | Direct V2.1 | M15 Lean | Order |
|---|---:|---:|---:|---|
| Affirm (backend) | 7.6 | **8.3** | 6.8 | V2.1 > V1 > Lean (clear) |
| GDMSI (embedded) | **8.6** | 8.4 | 7.0 | V1 > V2.1 > Lean (narrow) |
| Rivian–VW (data eng) | **8.6** | 8.5 | 6.6 | V1 > V2.1 > Lean (narrow) |
| Mean | 8.27 | **8.40** | 6.80 | |

**Cost per architecture** (total over the three postings):

| Architecture | Input | Output | Time | Evidence exposure (of 63 units) |
|---|---:|---:|---:|---|
| Direct V1 | 65.0k | 12.7k | 200 s | all 63 shown, 14–15 used |
| Direct V2.1 | 64.2k | 15.1k | 229 s | all 63 shown, 15 used |
| M15 Lean | 111.2k | 29.1k | 582 s | 55 in the ATS pack, 40 retrieved (23 filtered), 12–13 used |

**Decision (owner, 2026-12-09):**
- Direct generation is the direction.
- M15 is retired from generation development and frozen. Its code, tooling, results and requirement matching are kept.
- Direct V2.1 is the provisional production candidate, pending the owner's document review. V1 stays available.
- No role-specific routing. Three postings with one sample each do not establish general superiority.

### 7.1 Where M15 lost the evidence the reviewers missed (retrospective, 0 calls)

The trace uses the run's own ledgers: `ats-context.json`, `selection.json`, `bank.json` and `diagnostics.json`, plus the
evidence ledger `report/evidence-ledger.json`.

| Posting | Evidence | ATS requirement links | Retrieval | Writer | Composition | Layout |
|---|---|---|---|---|---|---|
| Affirm | ATCO: Power Automate rework, 2–3 GB → under 600 MB, about 2 min → 15 s | Linked only to context R16; mandatory R2 ("backend systems") went to the Power Apps unit | Retrieved (utility 0.26) | 3 candidates written | **Dropped**: "lost the space trade-off". It kept SharePoint, Power Apps and Power BI bullets for the same entry | Page full (98%); not the deciding stage |
| GDMSI | SOAR Unscented Kalman Filter (altitude, velocity, apogee prediction) | **None**. R23 ("design and/or analysis functions") went to the apogee predictor only | Retrieved as high-value professional work (utility 0) | 2 candidates written | **Dropped**: "lost the space trade-off" | Page full (98%) |
| Rivian–VW | All 7 ATCO units (the whole internship) | Context only (R11, R15, R20) or none | 6 retrieved, 1 filtered (below the 40-unit bound) | Candidates written for all 6 | **All dropped**: 4 lost the trade-off, 2 fell below the 0.05 utility floor. SOAR got 6 bullets | Page full (96%) |

**Cause:** composition values a unit only through its links to requirements. Evidence the ATS interpretation leaves
unlinked, or links only to context requirements, scores near zero however strong it is. The writer and the layout did
their part: candidates existed for every target unit, and the page was full of lower-value content.

Both Direct versions kept all three items: the ATCO result on every posting, the UKF for GDMSI, and the ATCO entry for
Rivian–VW. M15 development stays closed, and no change is proposed.

### 7.2 Fact-guard findings (diagnosed; narrow fixes with regression tests)

| Finding | Classification | Outcome |
|---|---|---|
| Affirm V2.1: "Designed static-fire plots …, and built on-demand chunk loading" (units: one recorded as designed, one as implemented) | Conservative description of verified accomplishments; each clause matches its unit. Not an unsupported claim or ownership | Guard defect: a multi-source bullet was checked against every unit's involvement using only its first verb. Fixed in `lib/profile/attribution.ts` |
| GDMSI V1: ParaGuardian "Co-designing embedded sensor fusion …" (team-attributed; source "Designing …") | Legitimate team-attributed wording | Guard defect: `TEAM_FRAMING` lacked -ing co-verbs. Fixed in `lib/intelligence/eligibility.ts` |

Neither finding involves a design target presented as an achieved result.

**Not weakened:** single-source bullets, nouns after "and", team sole-ownership verbs, bare "Designing" and "Co-leading"
all stay blocked (tests in `profile.test.ts` and `eligibility.test.ts`).

**Offline re-guard of the nine documents:** these two clear, and the other seven still have 0 blocking findings.

### 7.3 Remaining work

- Studio integration S1–S10 and the staged critique validation: `STUDIO_GENERATE_AND_CRITIQUE_PLAN.md` §4, §6 and §7.
- Stage 1 is 3 calls on Affirm Direct V2.1, ~67k in / ~24k out, ceiling 95k / 38k.
- Stage 2 is 2 combined calls on the GDMSI and Rivian–VW M15 Lean documents, ~50k / ~22k, ceiling 70k / 32k.
- No calls, generation experiments or production activation are authorized.
