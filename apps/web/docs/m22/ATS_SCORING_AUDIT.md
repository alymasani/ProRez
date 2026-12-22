# ATS scoring and evidence audit (2026-12-21)

Read-only and deterministic. **0 model calls.** Sources: production read-only queries, the ProRez GitHub connection (read-only API), and an offline replay of the stored job interpretations. Nothing in the writer, composition, template, scoring or production flags was changed. Per-requirement tables are in `docs/m22/private/ATS_AUDIT_REQUIREMENTS.md` (git-ignored).

## 1. Root cause of the discrepancy

ProRez computes four separate measures. The quality gate used the wrong one under the wrong name.

| Measure | What it is | Source | Dec-12 benchmark (Affirm / GDMSI / Rivian) | Today (7 jobs) |
|---|---|---|---|---|
| **Deterministic ATS** (`ats-compat-v1`) | How an ATS parses the file, plus keyword coverage. Weights: mandatory 30, skills 20, parsing 20, structure 10, preferred 10, experience/education 10; credit satisfied 1, partial 0.5 | `ATS_RUBRIC`, `lib/intelligence/config.ts:53`; `atsCompatibility`, `ats-engine.ts:129` | 96 / 77 / 76 | mean **85.6** (77–97) |
| **Qualification match** (`qualification-v3`) | How much of the posting the page shows, split into weighted units: mandatory/core 3, preferred tech 2, behaviours 1. Credit: direct/contextual 1, transferable 0.5, named only 0.25, unknown 0 | `QUALIFICATION_RUBRIC_V3`, `config.ts:487`; `qualificationCoverage`, `coverage.ts` | 34 / 55 / 39 | mean **41.6** (29–48) |
| **Evidence utilization** | Page credit divided by what the full record could earn (`coverage.document / coverage.record`) | `evidenceUtilization`, `coverage.ts` | n/a | mean 77 % (67–90 %) |
| **Hiring manager** (`hiring-review-v3.1`) | Model review | live call | 72 / 72 / 72 | 70–78 |

`[V]` The quality gate reads `qualification.score` as "ats" (`lib/intelligence/resume-quality.ts:149`). Its Studio card labels this number "ATS score (full posting)" (`components/studio/intelligence-v3.tsx:113`). That's the conflation: the 40.5 % figure is the qualification match. The rest of the UI already calls it "Qualification match (provisional)". The gate is off, so no résumé was affected.

The 40.5 % and the Dec-12 34 / 55 / 39 are the **same metric family** measured on different drafts. Affirm's production draft scores 41 today against 34 for the benchmark document. Nothing is inconsistent.

### Why the qualification match is structurally low
Mean weighted points lost per job across the 7 distinct jobs, by cause (definitions in §4):

| Cause | Points lost |
|---|---:|
| 1 Evidence in the record but not on the page | 14.8 |
| 2 Evidence on GitHub but missing from the record | 9.4 (+0.8 teammate-authored, unconfirmed) |
| 3 Semantic matching deficiency | 1.7 |
| 4 Insufficient depth (transferable or named only) | 5.5 |
| 5 Genuine gap | 24.7 |
| 6 Eligibility or status conditions | 1.4 |

- **Behaviours and practices make up 1–21 % of the weight.** These are units such as "keep stakeholders informed", "contribute to team community", "on-call", "debug others' code" and "code reviews". A one-page résumé rarely shows them, so they cap the score even when the candidate has done the work. The record ceiling (the page showing everything the record supports) averages only **53.6 %**.
- **A 75 % qualification match is therefore not reachable honestly** for these postings with the current record. After causes 1–3 are fixed, the upper bound averages **64.9 %**. On technical units alone (behaviours and eligibility excluded) it reaches 70–78 % for the four software jobs.

### Which metric should enforce 75 / 80
`[P]` Recommendation (owner decision):
- **The ATS thresholds of 75 minimum and 80 target belong on the deterministic ATS score.** That's what "ATS score" conventionally means: the file parses, the sections are recognised and the posting's terminology is present. Every audited résumé passes 75, and 5 of 9 drafts reach 80.
  - Caveat: it saturates near 96 on clean files, so it guards against failures more than it ranks drafts.
- **The qualification match should be gated relative to the record, not by an absolute 75:**
  - utilization of at least 90 % (the page shows what the record supports);
  - no omitted mandatory unit that the record supports;
  - the absolute value stays reported against the full posting, as required.
- **The page should show all three numbers under their own names.** Rename the gate card's "ATS score (full posting)" to "Qualification match (full posting)".

## 2. Evidence database against GitHub

`[V]` Production record: 21 experiences, 73 skills and 84 structured contributions. **Only 3 of the 140 repositories the GitHub connection can read are linked**: ParaGuardian, the SOAR AvionicsPropulsionPipeline and ProRez. All three were analysed on 2026-12-11. The owner's own commits (counted by the `alymasani` login) appear in 39 repositories.

| Source | Record today | GitHub finds (own commits / authored) | Status |
|---|---|---|---|
| **ProRez** | 0 accomplishments; 3 AI-extracted contributions from 2026-12-11 | 100+ own commits since 2026-12-05, all after that analysis: background worker with Postgres-notification wakeups, Playwright and Vitest suites, Chrome MV3 extension, Telegram bot, source-health governor, AI-agent workflow (`AGENTS.md`/`CLAUDE.md`) | **largest gap**; stale |
| **ParaGuardian** | 3 accomplishments + 7 contributions | own Milestone 8 (persistence, flash logging, automatic SOS delivery, power and outputs) and Milestone 9 (kinematic vertical estimator, synthetic benchmark); Android CI on GitHub Actions | partly missing |
| **SOAR** | 13 accomplishments | **23 reviews of others' pull requests** (17 AvionicsPropulsionPipeline, 3 RocketControlUnit) plus 20 PR comments; Nov-2026 PRs "CMSIS v2 migration" (BMB) and "CMSIS-agnostic FreeRTOS" (SoarOperatingSystem) | reviews and CMSIS work missing |
| **Boardly** (the team repository) | 5 accomplishments incl. JWT auth, Prisma modelling, Docker Compose | own 8 commits: **Selenium/pytest e2e suite** (tests, test-case docs, watchable runs), calendar, Gantt and dashboard UI, one backend Dockerfile change | e2e missing; auth/Prisma/Compose attribution to confirm (teammate holds 87 of 95 commits) |
| **Boardly DevOps** (EC2, k3s/Kubernetes, Terraform, Ansible, Jenkins) | none | **git history credits every file to the teammate**: Jenkinsfile 15/15 commits, `deploy/terraform/*`, `deploy/ansible/*`, `deploy/k8s/*`, `docker-compose.ci.yml` | **not promotable** without the owner's own account of what they did (pairing, running the pipeline, the execution log) |
| **ENSF 400 DevOps** | 1 accomplishment (containerised, Docker Hub) | own 26 commits: **Jenkinsfile** (+367 lines over 7 commits: build, unit, DB, BDD, SonarQube quality gate, deploy-to-test, OWASP ZAP API, Selenium UI stages), Gradle/PIT mutation testing, docker-compose, Java fixes; started from a course template | Jenkins / CI/CD / SonarQube missing; wording: "configured and extended" |
| **ENSF 519 deep learning** (course repository) | **absent** | own initial commit with the full pipeline: custom 4-block CNN (1.19 M params) vs fine-tuned ResNet-18, PyTorch/Torchvision, metrics (AUROC, F1, bootstrap CIs, McNemar), leakage-checked splits, SLURM script, 31 tests on synthetic fixtures | **missing**; the README says no GenImage results yet, so no accuracy claims |
| FoodDetection (Fridge app) | 6 accomplishments | own backend unit and integration tests with a test plan (Jest, coverage) | tests missing |
| Others | – | a few hackathon and personal repositories (a statistics dashboard, Swift experiments, tooling with CI quality gates) | optional |

Skills absent from the record although GitHub shows own work: Selenium, pytest, Jenkins, CI/CD, GitHub Actions, SonarQube, PyTorch, Torchvision, CNN/transfer learning, Jest, Playwright, Vitest, Three.js, Swift, code review. Not promotable: Terraform, Ansible, Kubernetes/k3s, AWS EC2 (the git history credits the teammate). The AWS Cloud Practitioner certification already exists.

Limitation: the count only includes commits linked to the `alymasani` login. SOAR commits made under another e-mail are not counted, so SOAR is under-measured. ProRez's own identity tools (`lib/github/identity.ts`) can confirm more identities.

## 3. Semantic matching

Two mechanisms exist:
- `[V]` **Qualification-v3 matches come from the stored AI interpretation** of each job (`ats-context-v2.1`, one call per job and record). A validator then downgrades bare skill-list mentions to "named only" (`ats-context.ts:219`). Hierarchical understanding therefore depends on that model call. A record change only shows up after a new interpretation.
- **The deterministic taxonomy** (`lib/ats/taxonomy.ts`, `SATISFIES` / `RELATED`) serves the fact guard, composition bank, evidence relevance and the older ATS engine. **Qualification-v3 doesn't consult it.**

Results for the listed relationships (`scripts/_audit` replay, offline):

| Relationship | Taxonomy today | Verdict |
|---|---|---|
| STM32H7 → ARM Cortex-M / microcontrollers | **"STM32H7" and "STM32H743" match nothing**: the alias regex forbids a letter or digit after "STM32" (`taxonomy.ts` pattern lookahead). "ARM Cortex-M7" also fails. No STM32 → ARM link | **defect**: valid hierarchy, add |
| FreeRTOS → RTOS | satisfied (0.95) | works |
| FreeRTOS → real-time systems | "real-time systems" matches no concept (`realtime` aliases are only "real-time scheduling") | **defect**: add aliases |
| SPI / BLE → communication protocols | SPI → embedded only; BLE not a concept; no "communication protocols" concept | add (valid) |
| publish-subscribe → event-driven architecture | neither is a concept | add (valid when the evidence describes the architecture) |
| Terraform → infrastructure as code | Terraform matched; no IaC concept | add (valid), but owner evidence is unconfirmed |
| k3s → Kubernetes | k3s not a concept | add (valid; k3s is a certified Kubernetes distribution) |
| flight-data replay → software validation | none | **transferable only** (0.5), never direct |
| Jenkins → CI/CD | satisfied (0.9) | works |
| Git → version control; Python → "a programming language" | none | add (valid). In the audit the interpretation scored both as **gaps** for Capital One and AlayaCare |

Interpretation misses seen in the stored contexts (deterministic evidence clearly present, credit 0): "programming language" (2 jobs), "version control" (2), "use AI-assisted tools / direct AI agents / GenAI" (AlayaCare, Kepler; ProRez is built with them), "code reviews" (3 jobs; 23 GitHub reviews), "maintaining automated tests" (AlayaCare).

`[P]` Generalising fix, no employer rules:
1. Fix the alias boundary so part numbers (STM32H7, Cortex-M7) match their family.
2. Add the valid relations above to `SATISFIES`, with transferable ones at ≤ 0.5.
3. Add a **deterministic backstop in qualification-v3**: when the interpretation leaves a unit at 0 but a record unit contains a `SATISFIES ≥ 0.85` concept for that unit's terms, credit it as contextual. Exposure stays "named only" (0.25), as today; scale constraints still need the record to state them.

## 4. Requirement-level results

Classes: **1** omitted from the résumé (record credit > page) · **2** missing from the record (GitHub-verified own work; 2* teammate-authored, confirm) · **3** semantic matching deficiency · **4** insufficient depth · **5** genuine gap · **6** eligibility or status.

| Job | Det. ATS | Qual. now | Record ceiling | After 1 | **After 1–3** | Technical only now → after 1–3 | HM |
|---|---:|---:|---:|---:|---:|---|---:|
| Affirm, SWE I Backend (benchmark) | 96 | 41 | 52 | 52 | **64** | 46 → 73 | 72 |
| Rivian–VW, Data Eng. Intern (benchmark) | 80 | 44 | 49 | 49 | **54** | 44 → 53 | 71 |
| GDMSI, Embedded (benchmark) | 77* | 55* | – | – | – | – | 72* |
| Capital One, Full Stack (Tachyon) | 79 | 46 | 58 | 58 | **70** | 44 → 71 | 78 |
| Capital One, Full Stack (Sprout) | 78 | 47 | 61 | 61 | **73** | 47 → 78 | 77 |
| Capital One, Data Scientist | 77 | 48 | 65 | 65 | **72** | 49 → 72 | 70 |
| AlayaCare, Full-stack (Python) | 92 | 29 | 42 | 42 | **71** | 32 → 78 | 70 |
| Kepler, Systems Engineering | 97 | 36 | 48 | 48 | **52** | 38 → 54 | 72 |

*GDMSI: Dec-12 benchmark values. `[B]` Production holds no GDMSI résumé or job interpretation, so its requirement table needs **1 interpretation call** (about 18k input / 5k output tokens). There are no embedded jobs among the stored reviews; the benchmark set is software 5, data 2, systems 1.

"After 1–3" is an upper bound. It ignores page space and assumes category 2 evidence is confirmed and added. Notable genuine gaps per job:
- **Affirm:** on-call / keep-the-lights-on, "at scale".
- **Rivian:** ELT, Databricks/Snowflake/BigQuery, dbt.
- **Capital One:** microservices, mobile, Agile ceremonies, design reviews.
- **Kepler:** MBSE/SysML, requirements traceability, trade studies (a systems-engineering role).

## 5. Recurring gaps, ranked (7 jobs, classes 4, 5 and 2*)

| Rank | Gap family | Jobs | Weighted pts lost | Nature |
|---|---|---:|---:|---|
| 1 | Collaboration and communication behaviours (stakeholders, non-technical audiences, team practices) | 6 | 36.4 | mostly unshowable on a page; partly evidence (ATCO, SOAR reviews) |
| 2 | Data pipelines and platforms (ELT, Databricks/Snowflake/BigQuery, PySpark, dbt, data quality) | 2 | 36.0 | **genuine skill**: acquisition |
| 3 | Systems engineering / MBSE (SysML, Capella, traceability, trade studies) | 2† | 25.5 | genuine, role-specific (†both drafts are the same Kepler job) |
| 4 | Engineering process (design reviews, acceptance criteria, release and test documentation) | 2 | 17.0 | partly evidence (ProRez milestone reports and handoffs) |
| 5 | Production operations (on-call, KTLO, availability at scale) | 1 | 15.0 | genuine; internship-level depth only |
| 6 | Debugging others' code / large codebases | 2 | 8.5 | evidence (SOAR reviews, ProRez size), needs the owner's wording |
| 7 | ML in production (model monitoring, deployment, risk modelling) | 1 | 7.2 | genuine (coursework only) |
| 8 | Cloud infrastructure (AWS build, Lambda, S3) | 1 | 5.7 | depth: certification plus DynamoDB only |
| 9 | Microservices, mobile, infrastructure as code | 1–2 | 3–4 each | genuine (IaC unconfirmed) |

Data shape for the Master Skills dashboard and Project Builder (no implementation this milestone): one row per gap family with `{family, jobs[], frequency, weightedPoints, mandatoryCount, classMix{depth,genuine,unconfirmed}, evidenceRefs[], action: "recover_evidence" | "acquire_skill" | "unshowable", sectors[]}`. It derives from `coverage.units` plus the audit classifier, with no new schema needed. `CoverageClass`/`NEXT_ACTION` in `coverage.ts` already map to `improve_resume` / `document_record` / `develop_or_document`.

## 6. Evidence proposals (owner confirmation needed; nothing written)

Each item would become an accomplishment or contribution with `owner_confirmed` ownership. Proposed wording stays factual; edit it freely.

1. **ProRez.** 4–6 accomplishments from the repository: the background worker and Postgres-notification wakeups; the M19–M22 Quick Apply / Telegram approval flow; the Chrome MV3 autofill extension with device pairing; the Playwright and Vitest suites; the per-source traffic governor; AI-agent-directed development workflow. **Tell me your preferred attribution wording for AI-assisted code** (the record already says "owner-directed … AI-assisted").
2. **ParaGuardian.** Milestone 8 (persistence, flash logging, automatic SOS delivery, power and outputs) and Milestone 9 (kinematic vertical estimator, synthetic benchmark), stated as implemented and validated on synthetic data (not field-tested); Android CI on GitHub Actions.
3. **SOAR.** "Reviewed 20+ teammates' pull requests for the propulsion data pipeline and rocket control unit"; "migrated board firmware to CMSIS-RTOS v2 / CMSIS-agnostic FreeRTOS wrappers". Confirm the scope of the CMSIS work.
4. **Boardly.** Add the Selenium/pytest e2e suite you wrote. **Confirm** whether you personally built the JWT auth, the Prisma models and Docker Compose (git credits the teammate), and what you did on the deploy pipeline (EC2/k3s/Terraform/Ansible/Jenkins). If you ran or debugged it but didn't author it, the honest level is "contributed" or "familiar", never "built".
5. **ENSF 400.** "Configured and extended a Jenkins pipeline (unit, integration, BDD, SonarQube quality gate, OWASP ZAP API tests, Selenium UI tests) for a Java web app". Confirm the dates.
6. **ENSF 519 deep learning.** New project: custom CNN vs fine-tuned ResNet-18 generalisation study in PyTorch, with leakage-checked splits and a statistical evaluation pipeline. **No results until the experiments run.**
7. **Skills.** Add Selenium, pytest, Jenkins, CI/CD, GitHub Actions, SonarQube, PyTorch, Jest, Playwright, Vitest and code review, each linked to the evidence above.

Expected effect: classes 1–3 move the four software jobs from about 44 % to 70–73 %, and the technical-only coverage to 71–78 %. The qualification match on these postings won't honestly reach 75 % without new skills (data platforms, operations) or behaviour evidence.

## 7. Recommended quality-gate configuration

- Keep `PROREZ_RESUME_QUALITY_GATE` **off** until the label fix and the evidence recovery are done; then use `report`.
- **ATS thresholds:** 75 minimum / 80 target, applied to the **deterministic ATS** score.
- **Qualification gate:** utilization ≥ 0.90; no record-supported mandatory unit left omitted. Report the absolute value with the record ceiling and an "achievable after evidence" line.
- **HM:** keep 70 / 80; the max-2-pass loop is unchanged.
- **Statuses:** "Evidence limited" when the record ceiling is below 75 % qualification (true today for every job audited).

## 8. Regression tests to add with the fixes (not yet written)

- **Taxonomy:**
  - `conceptIds("STM32H743")` → stm32 and `conceptIds("ARM Cortex-M7")` → arm; "real-time systems" → realtime; k3s → kubernetes.
  - Version control ← Git; programming language ← Python.
  - Negatives: C ≠ C++, Docker ≠ Kubernetes, replay → validation transferable (≤ 0.5), "exposure" stays named-only.
- **Qualification backstop:**
  - A unit at 0 with a `SATISFIES ≥ 0.85` record concept → contextual.
  - A skill-list-only mention → 0.25.
  - A constraint ("at scale") is never credited without a record unit that states it.
- **Gate:**
  - The ATS threshold reads `atsCompatibility.score`.
  - Utilization is computed against the record.
  - The label shows "Qualification match".
- **Attribution:** teammate-authored repository paths never produce `owner_confirmed` evidence without an owner action.

## 9. Token estimates for the next steps

| Step | Calls | Tokens (approx.) |
|---|---:|---|
| Evidence recovery from these proposals (owner edits and confirms) | 0 | 0 |
| Optional repository re-analysis (ProRez and ParaGuardian refresh; ENSF 519 deep learning, Boardly e2e and ENSF 400 added) | 12–15 | ~300k in / ~50k out (stored analyses: 13.7k/1.6k per repository, 16–33k/2.4–7k per subsystem) |
| Re-interpret the 7 jobs after the record changes (qualification re-score) | 7 | ~130k in / ~35k out |
| GDMSI interpretation | 1 | ~18k in / ~5k out |
| Taxonomy fixes and deterministic backstop | 0 | 0 |
