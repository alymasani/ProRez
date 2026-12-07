# M15 résumé quality and efficiency remediation (offline, 0 model calls)

Date: 2026-12-07. Input: Affirm run 2, Arm C (`docs/m16/m16j/private/affirm/runs/2026-12-07T06-03-52-725Z/`, plan `28b9d884822066c6`). Every result below was replayed from the persisted ATS context, writer response and bank. The lab provider throws on any call; all variants report `calls: 0`. M15 stays off in production; no production data, flags or prompts were changed.

Tooling: `scripts/affirm-lab.ts`
- `trace <run>` writes `<run>/lab/trace.json`: the per-accomplishment stage trace.
- `variant <run> <preset>` writes `<run>/lab/<preset>/{resume.pdf,resume.md,content.json,diagnostics.json,selection.json}`.

## 1. Where each accomplishment was lost (trace, `POLICY_V2` = run-2 code)

| Accomplishment | Retrieved | Best candidate (Q / R / U) | In packages | Selected | Cause |
|---|---|---|---|---|---|
| ATCO memory + runtime (2 min → 15 s) | yes, R17 contextual 0.8 | c0 AI, complete, 2 lines: Q 0.675, U 0.432 | yes | no; c52 compact (1 line, U 0.408) won | **Objective design.** The compact omits 2 of 4 metric facts, and the objective ignores `omittedFactIds`. Swap-in gains only dF +0.042 for +1 line. The cap also lowered c0: "Reworked" was not an IMPL verb, so ownership proxied to 0 and capped AI 3 → 1. |
| ATCO lifecycle reconstruction | yes | c13 AI: U 0.133, R 0.2 (domain floor) | yes | no (swap dF −0.162) | No requirement matched it (the ATS matrix is mostly soft or process items). Correct given the objective. |
| SOAR million-point static-fire visualization / adaptive averaging (same unit) | yes, relevance 0 | c19 AI: U 0.068 | no | no; the c86 master (3 lines, swap dF +0.189) lost on space | No requirement or professional value. The cap lowered c19's impact 2 → 1 and technical depth 4 → 3. |
| SOAR metadata/chunk loading | kept only because the bound had room | c18: U 0.06 | no | no | Same as above. |
| SOAR UKF / apogee predictor | yes | c30: U 0.074; c29 AI omitted metrics 32 and 7, and the cap lowered depth 4 → 2 | no | no | Same; the derived compact also cut inside "altitude, velocity, and acceleration". |
| WeSave backend | yes | c6: U 0.53 | yes | no (swap dF +0.188 for +2 lines; the entry header was never paid for) | Space trade-off. A correct optimization under the objective. |
| Alternative Agency | yes, R3 direct | c27: U 0.425 | yes | no (swap dF −0.395) | R3 was already covered, and the fragment penalty applies. The Ford market-analysis bullets were rejected by verb validation. |

Upstream:
- The ATS call matched the static-fire and UKF units to nothing, and R2 matched only 2 items.
- The pack's 55-accomplishment cap dropped the PostgreSQL, Docker, Spring Security and JUnit bullets before matching.

**Verdict.** The search itself works: for the matrix it was given, it returns the optimum or a near-tie. The failures are objective-design and proxy failures:
1. Dropped metrics cost nothing.
2. Technically deep employment and project work with no literal requirement match is worth only the 0.045 general floor.
3. Gaps in the heuristic verb list cap good model ratings.

## 2. Heuristic cap (does it suppress model judgement?)

- It lowered 29 of 210 AI ratings (14%): ownership −15, impact −10, technical depth −9, specificity −4 points.
- Most of these trace to IMPL missing common résumé verbs: Reworked, Delivered, Optimized, Calibrated, Configured, Developing, Reconstructed…
- **Fixed:** `quality.ts` IMPL now accepts verb forms only. Nouns ("engineers", "profile", "deployment") still fail; tested.
- The +1 cap itself is kept as the inflation guard.
- `why` is used only as a non-empty gate in `capAiQuality`; nothing downstream reads its content (relevant to §6).

## 3. Skills

| Finding | Status |
|---|---|
| The 8/12/16/20 options all scored F 44.813. n = 8 won by insertion order, because skills only add the 5% discoverability term, already saturated by technology lines. | **Fixed:** `skillValue` (0.05 × rank score of shown skills) now enters option ranking. It is gated to skills that match a requirement or the role's category affinity, so irrelevant items add nothing. The count comes from measured page space versus value; no fixed count. |
| Shortlist dedupe compared the number of groups, not their content. | **Fixed:** keyed on group:items. |
| "Amazon Web Services" in the posting did not credit the claimed "AWS". | **Fixed:** `rankSkills` matches every catalog alias; tested. |
| `selectedText` is unused. | Left unwired on purpose: skills are chosen per option, after selection, so wiring it would be circular. The repetition against technology lines is reported below. |
| A Technologies row repeats items already on the entry tech lines (v4: Power Automate, Power BI). | **Not implemented.** One observed case; needs a rule that skills already shown on tech lines carry a reduced discoverability value. Proposed for the next pass. |

## 4. Other confirmed defects fixed

- **`compactOf` cut inside enumerations** ("…estimate rocket altitude, velocity"). `insideEnumeration` now refuses a cut after a trailing comma, or before "and X" closing a short list. Tested with the UKF sentence.
- **Preservation.** `preservationFactor` = 1 − 0.3 × (omitted metric facts / source metric facts) multiplies U. It counts metric facts only, never technology or other facts, so numbers are not rewarded indiscriminately. Tested.
- **Professional floor.** An employment entry with technical depth ≥ 3 gets R ≥ 0.35. The floor raises U only and never counts as requirement coverage (`credits` stays empty; tested).

All new behaviour is in `DEFAULT_POLICY` `score-m15-v3`. `POLICY_V2` reproduces run-2 scoring for replay; the lab trace uses it.

## 5. Variant comparison (one page each, 0 calls, 0 fact-guard blocks)

Baseline for judgement: the original `arms/C/resume.pdf`. The lab "baseline" differs slightly because the alias and enumeration fixes are code changes. F is not comparable across policies; judge the text.

| Variant | Policy changes | Fill | Change vs original Arm C |
|---|---|---|---|
| `lab/baseline` | V2 + code fixes | 0.978 | Full ATCO bullet with the runtime metric; fuller Power BI bullet; AWS in Skills; loses the Awards row and the longer calibration wording. |
| `lab/v1-heuristic` | + requalified heuristic | 0.959 | Keeps the **compact** ATCO bullet; adds a short "Delivered a Power BI dashboard…" bullet; AWS in Skills. |
| `lab/v2-preserve` | + preservation 0.3 | 0.959 | Same as v1: preservation alone does not flip the ATCO near-tie, because the line cost dominates. |
| **`lab/v3-professional`** | + professional floor | 0.954 | **Full ATCO bullet (2–3 GB → 600 MB and 2 min → 15 s); UKF/apogee bullet; million-point static-fire bullet; fuller Power BI bullet; AWS.** Drops Eleet and the Awards row. |
| `lab/v4-skills` | + skill value (= `DEFAULT_POLICY`) | 0.954 | v3's content plus fuller, relevance-ranked Skills rows (MySQL/PostgreSQL/SQL/SQLite; Flask/Spring Boot/JPA/Node.js); the Technologies row repeats two tech-line items. |

Not recovered by any variant:
- **ATCO lifecycle, WeSave, Alternative Agency:** the trace shows these lose on legitimate space trade-offs under this posting's requirements.
- **Chunk loading:** merged into the static-fire bullet's unit.

Recommendation: v4 (`DEFAULT_POLICY` v3) as the candidate policy, pending owner review of the PDFs. The weights 0.3 / 0.35 / 0.05 were tested on this one posting only; they are hypotheses, not calibrated.

## 6. Lean writer contract (proposed, not executed)

Measured run-2 writer output: 9,289 output tokens (316 reasoning, 8,973 visible), 182 s, 43 candidates. 9 of 42 AI candidates were selected.

Projection: re-serialize the actual response, then convert characters to tokens at the measured 4.15 chars per token. These are estimates, not tokenizer counts.

| Contract | Est. visible output tokens | vs measured |
|---|---|---|
| Current (as returned, pretty-printed) | 8,973 | — |
| Current, minified | 7,707 | −14% |
| Drop `why`, keep ratings as an object | 3,456 | −61% |
| **Lean:** `{c:[{s,v,a,t,r:[d,i,o,s,p]}]}`, minified | **2,315** | **−74%** |
| Lean + per-candidate model priority `p` (0–3) | 2,377 | −74% |

Lean schema:

```ts
{ c: z.array(z.object({
    s: z.array(z.string().max(8)).min(1).max(3),           // unit aliases (unchanged)
    v: z.enum(["s","c","d"]),                              // standard / compact / detailed
    a: z.enum(ARCHETYPES),
    t: z.string().max(330),
    r: z.array(z.number().int().min(0).max(4)).length(5),  // technicalDepth, impact, ownership, specificity, professionalContext
    p: z.number().int().min(0).max(3).optional(),          // model priority for this job (evaluated, not trusted)
  })).max(60) }
```

Notes:
- **`why` removal.** `capAiQuality` would accept a rating with no reason under the lean contract (adapter: `why: "lean"`). The +1 cap stays the guard.
- **Master fallback.** Master sentences remain in the bank. A unit the writer skips still competes with its master sentence, so fewer candidates never removes evidence.
- **Fewer candidates.** Only 21 of 42 AI candidates had a requirement match. Filtering on that would drop v3's UKF and static-fire wins (domain-only). Instead, ask for one standard per unit and variants only for the top units by retrieval score. Projected at about 30 candidates, roughly −30% further (unmeasured).
- **Priority `p`.** Costs about 60 tokens. Compare it against the deterministic R before letting it influence selection.
- **Shared job-only interpretation.** The ATS call (18,492 in / 4,591 out, 88 s) both interprets the posting and matches accomplishments; matches are 24.8% of its output. Splitting out a job-only interpretation cacheable per posting saves those output tokens on reuse, and lets the 55-accomplishment pack cap stop dropping evidence. The input saving needs a measured split before any claim.

**Minimum-cost comparison (needs approval):**
- 1 writer call with the lean contract on the same Arm C inputs.
- The ATS context is replayed from the journal (0 ATS tokens).
- GPT-6.2 Sol Medium, 1 attempt, ≤ 20,000 input / ≤ 6,000 output tokens; repair, retries, fallback and critique off.
- Compose under `DEFAULT_POLICY` v3; compare against `lab/v4-skills` (same code, current contract) on: output tokens, latency, selected bullets, PDF.
- Expected cost: about 17k input + about 2.5k output.

## 7. Tests

`lib/composition/composition.test.ts`, block "M15 quality remediation" covers:
- IMPL verb forms vs nouns;
- the enumeration-safe compact;
- `preservationFactor`;
- the professional floor (employment only, depth ≥ 3, not coverage, off in V2);
- the AWS alias;
- the `POLICY_V2` switches.

Checks: full unit suite 82 files / 1,067 tests pass; `tsc` clean; eslint clean on the changed files.

**Not covered by unit tests:** skill-value option ranking and content dedupe; they were verified through the lab variants.
