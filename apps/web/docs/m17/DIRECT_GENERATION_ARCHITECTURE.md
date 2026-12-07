# Is the M15 composition architecture justified? Direct generation, examined (M17, 2026-12-07)

No model call, no production change, nothing deleted. The complementary-capability scoring work and the lean-merge
experiment are paused, as instructed.

## 1. Answer in brief

- **The direct-generation path already exists.** M14B's `runFreshGeneration` (`lib/intelligence/fresh-generation.ts`)
  writes the whole résumé in one structured call, which covers:
  - strategy and excluded entries with reasons;
  - section order, entries, bullets with sources, technologies, skills, awards and gaps.

  Code then validates aliases and sources, assembles protected fields deterministically, runs the fact guard, and renders
  and measures the document. It already prints the M16 structured facts whenever the evidence is projected. Nothing new
  is needed beyond three benchmark switches and a 280-line experiment script.
- **The architecture is not yet justified by evidence.** Every comparison so far changed two things at once: the evidence
  (legacy for A, M16 structured for B) and the architecture (direct for A, M15 for B). B's visible advantages could come
  entirely from the better evidence:
  - more numbers per bullet (0.93–1.0 against 0.53);
  - longer, more specific bullets;
  - no unsupported technology attribution.

  M15's own selection decisions produced the defects you listed. The one experiment that separates the two causes has
  never been run: direct generation on the M16 evidence. That is arm C below.
- **The model is not reliable alone either.** The writer produced claims the deterministic validation had to reject in
  both runs (3 each). Validation, provenance and rendering stay mandatory whatever the outcome.

## 2. Component accountability

Evidence comes from the Affirm runs, the lean experiment, the requirement-intelligence replays and the code. The verdict
is provisional until arm C is measured.

| Component | Problem it solves | Could Sol do it in the generation call? | Measured value | Token / latency cost | Demonstrated regressions | Verdict |
|---|---|---|---|---|---|---|
| Contextual ATS interpretation (AI) | Requirements, terms and evidence matches for scoring and the ATS report | Yes: the full posting is already in every generation prompt | None for selection: it made **no** match for UKF or static-fire. It discriminates in the ATS report (54 vs 60) | 18,492 in / 4,591 out / **88 s** per job and evidence version | Its mixed-role terms made "developing a desktop app" a direct backend match (Eleet on the page; R2 overstated) | **Optional:** ATS report feature only, off the generation path |
| Requirement matrix + term rules | Per-requirement coverage and status | Yes, implicitly | Explainability (`perRequirement`) | 0 tokens, ms | The Eleet defect; static-fire scoring 0 (maximum coverage) | **Optional (diagnostics)** |
| Evidence relevance scoring + retrieval (40 units) | Bounds the writer input | Yes: 41 eligible units fit in one prompt | **Not binding** (40 of 41 retrieved). Retrieval utility does not predict written value: UKF is **rank 29, utility 0** and is on every V3 page | Small | None (it never excluded anything that mattered here) | **Remove as a filter** at this record size; keep only as a token-budget guard for large records |
| Candidate bank (writer) | Several variants per unit for the optimizer | Not needed: direct generation writes only what it uses | **42–44 AI candidates written, 10–14 used** | Full 17,330 / **9,289** / 182 s; lean 17,160 / 3,997 / 79 s. A (whole résumé, direct): 17,467 / 4,072 / **64 s** | Splits complementary mechanisms (static-fire) into separate candidates | **Remove if C ≥ B** |
| Self-rating (5 dimensions) | Quality signal for scoring | Implicit in writing | Ratings agree between contracts (mean diff 0.12) but are then **capped by heuristics** | Reasons were 57% of full output | Double control: model ratings overridden by heuristic caps | **Remove if C ≥ B** |
| Heuristic quality caps | Keep model self-ratings from inflating | n/a without ratings | No independent measure | ms | Verb-form defects (`M15_QUALITY_REMEDIATION.md`); undervalued technically sophisticated work | **Remove with self-rating** |
| Pruning, entry packages, objective F, corroboration | Choose bullets and allocation | Yes | No measured gain separable from the evidence | ms (search 0.1–1 s) | Static-fire lost; ATCO runtime bullet lost in an earlier arm; Eleet selected; ties decided by weights | **Optional (experimental) if C ≥ B** |
| Beam search, greedy | Search the option space | Yes | Same | ~1 s | Same as above | **Optional** |
| DOM local layout search | Fill 90–97% without overflow | Partly: the model plans space but cannot measure | **Real:** B fill 0.97–0.99, 0 overflow; A (model + 1 correction call) 0.935 | 4–8 s, 0 tokens | None | **Keep measurement.** A deterministic fit (drop the model's lowest-priority bullet) is the minimal form; arm C tests it |
| Alias/source validation, fact guard, protected fields | Factual integrity | **No:** the model cites wrongly and over-attributes | **Real:** 3 rejected writer claims per run; A's React Native over-attribution; date drift caught | ms | None | **Mandatory** |
| Rendering, PDF checks, journaling, ledger, caching | Reliable execution and spend control | No | Real | ms | None | **Mandatory** |

Implementation size, excluding tests and fixtures:
- **M15:** about 2,600 dense lines in `lib/composition/`, plus `requirement-terms.ts`.
- **Direct path:** reuses `fresh-generation.ts` (758) and the shared evidence, facts and render code that both paths already
  need.

## 3. What A actually shows (and does not)

A (M14B, stored) was generated from the **legacy, condensed** evidence. It was steered by:
- the 7-project and 55-accomplishment caps;
- a code-ranked `<evidence_plan>`;
- code relevance labels on every entry;
- a contextual ATS interpretation.

Its weaknesses are the short bullets (14.8 words, 0.53 numbers per bullet), no UKF, and Eleet and WeSave on the page. They
cannot be attributed to direct generation alone.

Its 5 fact-guard blocks are mostly **evidence drift**, not model fabrication:
- three are dates corrected in the master record after A was generated;
- two are React/React Native on a Fridge bullet, out of scope only under the newer M16 technology attribution.

## 4. The controlled experiment (prepared; awaiting approval)

| | A: original M14B | B: corrected M15/M16 lean writer | C: direct Sol generation |
|---|---|---|---|
| Source | stored artifact (0 calls) | offline replay `rematch/matching-skills/` (0 calls) | **one new call** |
| Evidence | legacy (condensed) | M16 structured, 41 eligible units | **same as B:** M16 structured, the same 41 eligible accomplishments (B's eligibility policy applied, so C cannot use facts B was denied) |
| Job interpretation | contextual ATS call | contextual ATS call (reused) | **none:** full posting only |
| Selection, allocation, consolidation, skills | model + code plan | code optimizer over a model-written bank | **model only** (no caps, plan or relevance labels) |
| Validation | fact guard | fact guard + bank validation | fact guard + alias/source validation (same rules) |
| Fit | model + 1 correction call | DOM local search | render + deterministic trim of the model's lowest-priority bullet |
| Template / page / model | classic / 1 / Sol Medium | classic / 1 / Sol Medium | classic / 1 / Sol Medium |

**Plan:** `docs/m17/AFFIRM_PLAN_DIRECT.md`, produced by `scripts/affirm-direct.ts plan` with 0 calls.

| Budget item | Proposed |
|---|---|
| Model calls | **1** (step `C:direct`); repair, corrective passes, retries and fallback off |
| Input | estimated 21,849 tokens (the estimator ran 12% high on the lean run, so about 19.5k expected); ceiling **30,000** |
| Output incl. reasoning | reserve 7,000 (A used 4,072 on less evidence); ceiling **10,000** |
| Plan hash | `5d875e0489ae8bc3` (request `a82e6fe3789ab29e`) |
| Run command | `PROREZ_DIRECT_APPROVED=5d875e0489ae8bc3 PROREZ_STUDIO_FALLBACK=none npx tsx scripts/affirm-direct.ts run <run2>` (refuses on any mismatch) |
| Comparison | `affirm-direct.ts compare <run2> <out>` (0 calls): PDFs, text and metrics for A, B (lean and full) and C |

Expected cost against B:
- **B:** 2 calls, about 35.7k in / 8.6k out, about 167 s of model time.
- **C:** 1 call, about 20k in / 4–7k out, roughly 60–120 s.

**Measured for each document:**
- the owner's blind quality judgment, using the M16J rubric (engineering credibility, selection, specificity, writing);
- the accomplishment markers: ATCO memory and runtime, Power Apps in 3 weeks, UKF/apogee, static-fire, averaging,
  chunked retrieval, load-cell backend, tests;
- bullets, words, numbers and technologies per bullet;
- skills shown against the supported posting skills;
- fact-guard blocks, pages and fill;
- tokens, latency, calls, and the lines of code on the path.

**Decision rule, fixed before the run:**
- **C ≥ B** on owner review and markers, with 0 fact-guard blocks, at lower cost: make direct generation the default
  résumé path. Validation, deterministic fit and rendering stay mandatory. M15 scoring, search, bank and self-rating become
  optional experimental diagnostics, and further work on them stops.
- **C has fact-guard blocks but better selection:** the architecture answer is still "direct". The open question becomes
  whether one validation-driven repair call is worth it, which needs a separate approval.
- **C clearly worse at selection or allocation** (e.g. drops the ATCO metrics or UKF, or pads): M15's selection layer has
  demonstrated value. Keep it, but cut what has no value (the bank variants and self-rating) first.

**Caveat:** this is one sample per arm. Run-to-run variation is unmeasured (you asked for no variance calls). A close
result should be read as a tie, not a win.

## 5. Changes made (benchmark-only; production behaviour unchanged)

| File | Change |
|---|---|
| `lib/intelligence/fresh-generation.ts` | Optional `direct: { allEvidence, plan, relevanceLabels }` switches (default absent = M14B as before) |
| `lib/intelligence/evidence.ts` | Optional `relevanceLabels: false` on the evidence pack |
| `scripts/affirm-direct.ts` | `plan` / `run` / `replay` / `compare`: journaled, ledger-guarded, approval-gated by plan hash, local DB only |

Unit tests: 1,094 pass; tsc and eslint clean.
