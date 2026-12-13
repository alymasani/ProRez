# Composition v2: offline regression and live validation plan (2026-12-12)

Commit `dfbc8a6`. Code: `lib/intelligence/composition-v2.ts`, `lib/studio/format.ts` (`TEMPLATE_CAPABILITIES`), `lib/intelligence/fresh-generation.ts`.

## What changed
Résumé generation now has three layers:
- **Intelligence** (Direct V2.1 writer): unchanged. Astra Medium writes the bullets.
- **Composition** (`composition-v2.ts`): chooses which written bullets to show. It never rewrites text.
- **Presentation** (Jake's template): unchanged. Its capabilities are declared in `TEMPLATE_CAPABILITIES`, so the composer reads the template's limits instead of holding Jake-specific constants.

Composition v2 replaces v1's positional cuts (always drop the last bullet) with value-ranked cuts.
- Each bullet gets a deterministic value score: metric, mechanism (a connector plus a technology), job-requirement hits, technology hits and specificity.
- On overflow it tries, in order:
  1. Duplicates.
  2. Low-value bullets above the soft preference.
  3. Project format change (detailed to inline, keeping each project's strongest bullet).
  4. Experience down to its minimum.
- Among the options it picks the one with the best coverage score, then the highest total value.
- It adds bullets back to fill space only when a candidate is not redundant and either scores at least 2 or adds coverage.
- Hard rules: one project format per résumé, one page, no overflow. Soft rules: bullets per entry (default 2–4) and fill.
- Profiles: balanced, experience-focused, project-focused, specialist. The profile is chosen from how much of the job's requirements only projects cover (thresholds are `[H]` and untuned). No employer-specific rules.

## Rollout
Both changes are off by default and versioned:

| Flag | Default | On |
|---|---|---|
| `PROREZ_INTEL_COMPOSITION` | `structure-v1` | `structure-v2` |
| `PROREZ_INTEL_STRUCTURE_PROMPT` | unset | `structure-pref-v1` |

- When the prompt flag is on, `promptVersion` gets the suffix `+structure-pref-v1`, so generation caches don't mix the two prompts.
- Generation results record `compositionVersion`, the structure report and up to 24 reserve bullets.
- Existing approved documents and versions are not touched.

## Offline regression (0 model calls)
Input: the nine saved Astra vs Sol benchmark résumés and their frozen jobs. Each arm recomposes the same written content. Script: `scripts/bullet-structure-benchmark.ts`. Private outputs stay in the git-ignored bench folder.

| Metric (mean over 9) | Saved baseline | structure-v1 | structure-v2 |
|---|---|---|---|
| Résumés breaking the structure rules | 5 | 0 | 0 |
| Mixed project formats | 3 | 0 | 0 |
| Pages > 1 | 0 | 0 | 0 |
| Fact-guard blocks | 0 | 0 | 0 |
| Qualification score (min) | 41.67 (34) | 41.78 (35) | 41.78 (35) |
| Requirements shown | 9.44 | 9.44 | 9.44 |
| Page fill (min) | 0.979 (0.93) | 0.956 (0.918) | 0.965 (0.93) |
| Bullets with metrics | 3.22 | 3.11 | 3.22 |
| Total bullet value | 57.3 | 56.3 | 57.6 |
| Retention of metric / mechanism / top-quartile bullets | — | 0.963 / 0.958 / 0.972 | 1.0 / 1.0 / 1.0 |
| Redundant pairs shown | 0 | 0 | 0 |
| Wall time (9 recompositions, Chromium measurement) | — | 4.6 s | 11.6 s |

Hardest case (backend, Astra Medium):
- v1 removed a whole project: fill 0.918, top-quartile retention 0.75.
- v2 kept both projects, with 2 bullets per experience and 2 per project: fill 0.996, qualification 35, top-quartile retention 1.0.

**Result `[V]`:** v2 keeps v1's structural fixes without losing any metric, mechanism or high-value bullet.

## Limits of this evidence
- The saved runs had no reserve bullets. The benchmark saved only `content`, and `FreshGenerationResult` didn't expose reserves. Fixed: reserves are now returned, saved with the generation result and written by `scripts/astra-vs-sol-benchmark.ts`. The fill step is therefore untested on real reserves.
- The structure prompt (`structure-pref-v1`) can't be tested offline. Recomposing old content says nothing about how the writer reacts to the new prompt.
- The snapshot evidence predates the ParaGuardian attribution fix (below).
- The value score is a heuristic (`[H]`), not a hiring-manager judgment.

## ParaGuardian ownership
- **Cause:** the production project description still said "Personal scope to confirm." Eligibility therefore marked the entry `team`, and the guard forced contribution wording, even though all 8 kept accomplishments are `owner_confirmed`.
- **Fix:** an attribution entry whose kept accomplishments are all owner-confirmed is treated as resolved. Partly confirmed entries stay `team`. Covered by `eligibility.test.ts`, and checked read-only against production: the attribution was `team` before the fix and is none after.
- The SOAR optimisation (teammate's work) is a separate entry and is not affected.

## Live validation plan `[PEND]` owner approval
- **Calls:** at most 3 Astra Medium writer calls, with `structure-v2` and `structure-pref-v1` on, using the frozen backend, ml-data and embedded inputs.
- **Cost estimate** (from the Astra benchmark): about 21–23k input and 2.2–2.4k output tokens per call, 50–55 s each, roughly 66k input and 7k output tokens in total. The nine-call benchmark used about 12 points of the five-hour allowance, so expect about 4.
- **Comparison:** export PDFs next to the saved baselines (kept), compare blind, and record telemetry.
- **Activation gate:** turn the flags on only if bullet quality, coverage and facts do not regress.
