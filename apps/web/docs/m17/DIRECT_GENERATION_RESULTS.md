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
