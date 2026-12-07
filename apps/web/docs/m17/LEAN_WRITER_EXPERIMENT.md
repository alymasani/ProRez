# Lean writer experiment and composition acceptance (Affirm, 2026-12-07)

One approved model call. Production untouched, nothing committed, M17B–H not started.

## 1. Rendered documents

Folder: `docs/m16/m16j/private/affirm/runs/2026-12-07T06-03-52-725Z/lean/2026-12-07T06-45-38-338Z/comparison/`. Each document has a `.pdf` and a `.md` text copy.

| File | What it is |
|---|---|
| `lean@v3.0.pdf` | **Lean writer** (this experiment), composed under `score-m15-v3` |
| `full-ref@v3.0.pdf` | **Full-writer reference**: the run-2 writer response replayed from its journal (0 calls), today's code, same policy |
| `A_M14B_stored_.pdf` | Original M14B Arm A |
| `C_original_run_2_v2_.pdf` | Original M15/M16 Arm C (run 2, `score-m15-v2`) |
| `offline_v3.pdf`, `offline_v4.pdf` | Offline lab variants from the remediation report |

All artifacts of the run (manifest, journaled raw response, attempts, banks, diagnostics, selections, guard results) are under `…/lean/2026-12-07T06-45-38-338Z/arms/` and `responses/`.

## 2. What was held constant

- **Plan.** Hash `85c4ba30e5e0de37`. Implementation fingerprint at run time `97c2eb791cd6df0f`, on HEAD `a8603bd` plus uncommitted changes. Plan file: `docs/m17/AFFIRM_PLAN_LEAN.md`.
- **Inputs.** Same job (`8093343a`) and evidence (`3524ed30…`). The run-2 interpretation (`ats-context.json`) was reused, so no ATS call was made.
- **Evidence prompt.** The same 40 retrieved units in run 2's order. The prompt is byte-identical to run 2's: the full-contract request reproduces run 2's journal hash `11dc1dc06a04`.
  - Today's heuristics order the same units differently, a side effect of the approved verb fix. A benchmark-only `retrievedOrder` option restores run 2's order.
- **System text.** Identical except the rating-format line and one output-key line (unit-tested).
- **Unchanged writing instructions:**
  - writing rules;
  - rating anchors;
  - candidate instructions (one standard per unit, variants only when meaningful);
  - retrieval limits.
- **Call settings.** Codex `gpt-6.2-sol`, Medium effort. One attempt; repair, retries, fallback and critique were all off.
- **Lean contract** `m15-writer-lean-v1/writer-out-lean-v1`: `{c:[{s,v,a,t,r:[technicalDepth,impact,ownership,specificity,professionalContext]}]}`, with no reasons.
  - It keeps the text, source references (`s`), variant identity (`v`) and archetype, plus compact and detailed alternatives.
  - Fact validation is unchanged; it runs on the same drafts.
  - It has its own bank cache key.
- **Ratings without reasons.** `capAiQuality` takes a `"numeric"` contract that uses the model's numbers without reasons. The +1 cap over the heuristic still applies. Production (`"explained"`) still requires a reason.
  - All 44 accepted lean AI candidates were rated by the model (`ai_capped`); none fell back to the heuristic.
  - A malformed rating array would fall back for that candidate only. Tested; none occurred.

## 3. Tokens and latency (measured)

| | Run-2 full writer | Lean writer | Change |
|---|---|---|---|
| Input tokens | 17,330 | 17,160 | −1% |
| Output tokens incl. reasoning | 9,289 (316 reasoning) | **3,997** (188 reasoning) | **−57%** |
| Raw response | 37,244 chars | 12,402 chars | −67% |
| Bullet text in the response | 7,005 chars (19%) | 7,223 chars (58%) | same text volume |
| Writer latency | 182.1 s | **78.9 s** | **−57%** |
| Composition after the call (search, layout, render) | 7.8 s | 7.3 s | — |
| With the reused interpretation (88.5 s in run 2) | ~278 s end to end | ~176 s | −37% |

- **Ceilings.** The call stayed within the approved ceilings (1 attempt, 20,000 input, 6,000 output). Codex cannot cap output, so the ceiling was enforced by a reservation before the call and checked after it.
- **Projection.** The earlier projection of about 2.3k visible tokens was too optimistic. The measured visible output is 3.8k: compact JSON tokenizes at about 3.3 characters per token, not the 4.15 that was assumed.

## 4. Document comparison (measured; same renderer and template)

| | Fill | Bullets (exp / proj) | Avg words | Tech per bullet | Numbers per bullet | Skills (rows / items) | Fact-guard blocks | Owner-named items |
|---|---|---|---|---|---|---|---|---|
| A (M14B) | 0.935 | 17 (7 / 10) | 14.8 | 1.76 | 0.53 | 3 / 16 | 5 | 5 |
| C original (v2) | 0.957 | 13 (8 / 5) | 22.5 | 2.23 | 0.92 | 3 / 8 | 0 | 4 |
| offline v3 | 0.954 | 14 (10 / 4) | 24.1 | 1.86 | 0.93 | 4 / 8 | 0 | 9 |
| offline v4 | 0.954 | 14 (10 / 4) | 24.1 | 1.86 | 0.93 | 4 / 16 | 0 | 9 |
| **full-ref (v3)** | 0.954 | 14 (10 / 4) | 23.6 | 2.00 | 0.93 | 4 / 16 | 0 | 7 |
| **lean (v3)** | 0.978 | 14 (8 / 6) | 23.2 | 2.14 | 1.00 | 4 / 16 | 0 | 5 |

- **Owner-named items:** ATCO memory, ATCO runtime, Power Apps in 3 weeks, lifecycle, UKF, apogee, static-fire, averaging, chunk loading, Flask backend, Three.js, Fridge tests, WeSave.
- **Requirement coverage.** Full-ref and lean both cover 12 of 18 requirements, with the same gaps.
- **ATS.** The deterministic ATS score is 96 for every document.

### Lean vs full reference, by content

| Entry | Full reference | Lean |
|---|---|---|
| ATCO | 5 bullets: memory **and runtime** metrics, Power Apps in 3 weeks, SharePoint, Power BI, plus a weak "dashboard in two days" | 4 bullets: same metrics and facts, without the weak fifth bullet |
| SOAR | 5 bullets incl. **UKF/apogee** and full calibration ("statistical and machine learning techniques") | 4 bullets; **no UKF**; calibration cut to the derived compact |
| Cinema | 2 bullets (seat API; Stripe) | 2 bullets; the seat bullet reads better (one sentence instead of two) |
| Fridge | 2 bullets | 3 (adds a React Native app bullet) |
| Eleet | — | 1 bullet (C# desktop app, in progress) |

Reading the two documents: the reference is moderately stronger for a backend hiring manager because of SOAR's technical depth. Lean is equal or better on ATCO and the Cinema project, and bullet-level writing quality is the same.

## 5. Contract effect or sampling variation?

The evidence points to sampling variation amplified by the composition objective, not to the contract.

- **Same generation structure:**
  - 45 vs 43 candidates;
  - all 40 units covered by both;
  - 4 vs 2 merges;
  - 5 vs 3 non-standard variants.
- **Same rating semantics.** Mean raw ratings differ by at most 0.14 in any dimension. Across 43 same-unit, same-variant pairs, the mean absolute rating difference is **0.12**; mean wording similarity is 0.72, which is normal resampling.
- **Same ratings on the bullets that changed.** The lean UKF candidate and the full-calibration candidate carry exactly the same capped ratings as the full-contract ones ({4,2,3,3,2} and {3,2,4,3,2}).
- **Near-tie selection.** The choice is a near-tie, swung by a matching defect (§7.1).
  - On the lean bank, the reference-style selection (UKF plus full calibration in place of Eleet and React Native) fits in one line less and scores F 45.06 vs 45.64: a 1.3% difference.
  - The Eleet bullet wins with U 0.50 against UKF's 0.26 only because "Developing" literally matches the term "developing" of essential requirement R2. R2's full requirement is "Previous work … designing, developing and launching backend systems at scale".
- **Not proven.** A single sample cannot prove the contract had no effect. A second lean sample, or a second full sample, would measure run-to-run variance directly. Neither was run.

## 6. SOAR static-fire consolidation (§6 of the brief)

- **Neither writer merged them.** The static-fire pipeline (adaptive averaging; U9) and the metadata/chunk-loading mechanism (U11) came back as separate bullets from both writers.
- **They are separate units in the record.** The instruction "merge related facts of the SAME entry when that makes a stronger engineering story" competes with "for every unit write one standard candidate", so the model treats units independently.
- **Opportunity.** A consolidated bullet ("…adaptive-resolution averaging and metadata-driven chunk loading…") needs a substantive instruction change. One example: ask for one merged candidate when the units share a mechanism or structured sources.
- **Recorded, not done.** This is a writer-quality improvement opportunity and was **not** done here, because it would break the isolation of this experiment.
- **Why it matters.** When static-fire does appear (offline v3/v4), the master or compact wording drops chunk loading.

## 7. Findings

### 7.1 Confirmed defects

1. **Generic activity terms earn full direct credit.**
   - The saved interpretation gives R2 the terms `designing`, `developing`, `launching` and `internship experience`. The literal matcher credits any single term as **direct**.
   - Only 2 of 93 candidates were affected, but one of them reshaped the lean page.
   - Proposed fix (not applied): never accept a bare activity verb or "experience" as a standalone requirement term. Direct credit needs the requirement's object ("backend systems").
2. **Offline v3/v4 were approximations.** The lab could drop derived compacts that the current code no longer produces, but it could not add new ones. The replayed reference has 91 candidates and is the faithful baseline. It picks a Power BI bullet where v4 picked static-fire: another near-tie.
3. **The v3.1 tech-line repeat discount was ineffective, so it was removed.**
   - In this session's first build it changed no document: the v3.0 and v3.1 PDFs were byte-identical. By design, it could only shrink the number of skills shown, never change which skills.
   - 12 to 14 of the 16 skills shown also appear on entry technology lines, in every v4-era document.
   - A real fix re-ranks skills after entries are chosen. It is not circular, because the entries are fixed by then. Proposed, not built.

### 7.2 Architectural limitations

- **Near-tie instability.** Selection swings between substantively different documents on F differences around 1%, for example UKF vs Eleet, or static-fire vs a two-day dashboard. Internal F does not separate these the way a reader would.
  - Small wording changes from resampling move whole bullets.
  - This is the main reason not to judge by composition scores.
- **Technical depth without a requirement match is worth little.** UKF (Q 0.74) gets only the 0.35 professional floor, so U is 0.26. The Eleet bullet (Q 0.50) gets R 1.0 from one generic verb, so U is 0.50.
  - The floor treats all unmatched deep work alike, whatever its transferable relevance.
  - Capability-level relevance is the M17 item that addresses this, and it is out of scope here.

### 7.3 Optimization hypotheses (not tested)

- **Fewer candidates.** 12 of 44 lean AI candidates were selected (27%). Asking for variants only on the top units could cut output by about 30% more. Untested, and it carries the retrieval-loss risk the brief warns about.
- **Shared job interpretation.** Splitting the ATS call into a job-only interpretation, cacheable per posting, would remove repeated interpretation (88 s, 4.6k output tokens per résumé after the first).

### 7.4 Future product requirements (not started)

- Hiring-manager critique, to catch exactly the UKF-vs-Eleet judgement.
- Studio integration of the lean contract.
- Multi-posting calibration of `score-m15-v3`.

## 8. Acceptance

| Criterion | Result |
|---|---|
| Meaningful token reduction | **Met:** −57% output tokens and −57% writer latency, with the same input |
| No material degradation in actual résumé quality | **Met for the writer contract:** same candidate structure, rating agreement 0.12, equal bullet quality and same coverage. **Not met for the composed document:** lean is weaker on SOAR, for the reasons in §5 and §7.1 |
| Factual integrity | 0 fact-guard blocks in both; the same 3 deterministic rejections ("analyzed", "wrote" claims), in both |

Recommendation:
- Adopt the lean contract as the M15 writer contract when M15 is next enabled. It stays behind `writerContract: "lean"`; the default remains `"full"`.
- Fix §7.1(1) before judging any composed document.
- Do not treat a single sample as proof of equivalence: a second lean sample would settle variance at about 4k output tokens.

## 9. Code changes (uncommitted)

| File | Change |
|---|---|
| `lib/composition/writer.ts` | Lean schema, normalizer, adapter and system (derived from `WRITER_SYSTEM`), `writerContractSpec`, versioned contract string. The full schema and system are unchanged; this was checked against the run-2 hash. |
| `lib/composition/quality.ts` | `capAiQuality(…, contract)`: `"numeric"` accepts numbers without reasons. |
| `lib/composition/bank.ts` | `CandidateDraft.ratingContract`. |
| `lib/composition/pipeline.ts` | `writerContract` option (default full) with a contract-aware bank key and repair path; benchmark-only `retrievedOrder`; skills value and option dedupe moved into tested helpers. |
| `lib/composition/scoring.ts` | `POLICY_V2` is the **default again** (production isolation). The revision is `POLICY_V3` (`score-m15-v3`, selectable, listed in `SCORING_POLICIES`). Adds `skillsSectionValue` and `distinctOptions`. |
| `scripts/affirm-lean.ts` | `plan`, `run`, `replay` and `compare`. |
| `scripts/affirm-lab.ts` | Presets reference `POLICY_V3`. |

New tests in `composition.test.ts`:

| Area | Covered |
|---|---|
| Regression | AWS and Amazon Web Services (both directions); skills-option dedupe by content; tie broken by relevant skills only; complete vs incomplete lists; metric preservation; a relevant project vs unrelated employment |
| Lean contract | Instruction identity; numeric ratings used without reasons; adapter with malformed-array fallback; cache key |

Checks:
- Unit tests: 82 files, 1,077 tests pass.
- `tsc` is clean; eslint is clean on the changed files.
- Replaying the run from its journal (0 calls) reproduces both documents byte-for-byte.
- DB and e2e suites were not run.
