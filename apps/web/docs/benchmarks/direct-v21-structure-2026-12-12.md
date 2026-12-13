# Direct V2.1 bullet structure policy: before/after on the nine Astra vs Sol résumés (2026-12-12)

## What changed

`lib/intelligence/bullet-structure.ts` adds a deterministic structure policy to Direct V2.1 (`runFreshGeneration`). It makes **0 model calls** and changes no prompt, evidence weighting, scoring rubric or template.

| Rule | How it is enforced |
|---|---|
| Experience: 2–4 bullets per entry | A 5th+ bullet is removed (the model's order is kept, so the last ones go). A 1-bullet entry is raised to 2 with a fact-guarded reserve bullet from the same generation call, otherwise with that entry's own verified, uncited master accomplishment (verbatim, origin `master`, ≤ 320 characters). If neither exists, the entry is left as it is and reported in `structure.violations`. Nothing is padded or split |
| Projects: one mode for the whole section | All single-bullet projects → **inline**. All 2–4 → **detailed** (capped at 4). Mixed → detailed only if every single project can be raised to 2 with verified material, otherwise inline (each project keeps its first, strongest bullet). Owner-locked entries are never changed |
| Experience first, projects fill gaps | Overflow cuts, in order: project bullets above the mode's minimum, 4th experience bullets, detailed → inline, whole projects (last first), experience bullets above 2. When the job has an ATS context, the cut that keeps the highest qualification score wins (ties keep that order), so a project carrying an uncovered requirement is kept over a redundant bullet. Underfill adds reserve bullets to experience first, then to detailed projects, never past 4; master text is never used just to fill space |
| Page use by content, not format | Only bullets and entries change. Typography, margins, spacing and templates are untouched; every step is measured with the same Chromium renderer |
| Corrective model passes | A condense or expand pass (existing, ≤ 1) is held to the same policy afterwards, again with 0 extra calls |

`FreshGenerationResult.structure` reports the project mode, bullet counts, the experience share of bullets (the per-job weighting actually chosen), each action and any remaining violation.

**Project Generator compatibility:** projects it completes become ordinary verified project entries, so the same policy applies. The coverage-aware cut keeps the project that closes an uncovered requirement, which is the signal the generator will target.

## Validation: `scripts/bullet-structure-benchmark.ts` (0 model calls)

The policy was re-applied to the nine saved résumés (3 jobs × Sol medium, Astra low, Astra medium). Each was measured with the Chromium renderer at the benchmark's frozen format and scored with the saved v2 ATS contexts. **Limit:** the saved runs did not keep their reserve bullets, so raising and refilling here could only use verified master accomplishments. A live generation also has its fact-guarded reserves.

| Metric | Before | After |
|---|---|---|
| Résumés breaking a rule | 5 / 9 | **0 / 9** |
| Experience entries with 1 bullet | 2 | 0 |
| Experience entries with > 4 bullets | 0 | 0 |
| Résumés with mixed project formats | 3 | 0 |
| Pages (target 1) | 9 × 1 | 9 × 1 |
| Fact-guard blocking issues | 0 | 0 |
| Qualification score, mean (min) | 41.7 (34) | 41.8 (35) |
| Job requirements shown, mean | 9.4 | 9.4 |
| Page fill, mean (min) | 0.979 (0.930) | 0.956 (0.918) |
| Model calls added | — | 0 |
| Renderer measurements | — | 11 in total (1–2 per résumé), 5.4 s in total, max 2.0 s |

Per résumé (bullets per experience entry → after; projects → after, mode; qualification):

| Job / model | Experience | Projects | Qualification | Fill |
|---|---|---|---|---|
| backend / Sol medium | 3,3,2 (unchanged) | 2,2 detailed | 39 → 39 | 0.974 |
| backend / Astra low | 2,2,3 (unchanged) | 3,3 detailed | 36 → 36 | 0.993 |
| backend / Astra medium | 2,3,**1**,2 → 2,3,2,2 | 2,2 → 2 detailed (one project cut to fit) | 34 → 35 | 0.996 → 0.918 |
| embedded / Sol medium | 4,3,4 (unchanged) | 1,1 inline | 49 → 49 | 0.930 |
| embedded / Astra low | 4,4,**1**,3 → 3,4,2,3 | 1 inline | 46 → 46 | 0.989 |
| embedded / Astra medium | 4,4,4 (unchanged) | 1,1 inline | 55 → 55 | 0.985 |
| ml-data / Sol medium | 3,4,2 (unchanged) | **1,2,1** → 1,1,1 inline | 38 → 38 | 0.973 → 0.931 |
| ml-data / Astra low | 3,3,2,2 (unchanged) | **1,2** → 1,1 inline | 39 → 39 | 0.977 → 0.934 |
| ml-data / Astra medium | 3,3,2,2 (unchanged) | **1,2** → 1,1 inline | 39 → 39 | 0.995 → 0.953 |

### Findings

- **Formatting:** every result now follows the rules; the four already-compliant results are byte-for-byte unchanged.
- **Coverage:** no loss. The first version cut a whole project by fixed order on backend / Astra medium (34 → 24); choosing cuts by qualification score fixed it (34 → 35). Coverage-aware cutting has its own unit test.
- **Page use:** the three ml-data résumés give up one project bullet (inline mode) and end at 0.93–0.95 fill, still inside the 0.85–0.97 target. In a live run the freed line goes to a reserve bullet when one fits. Backend / Astra medium drops to 0.918 because raising its 1-bullet internship forced a cut.
- **Writing quality:** 2 of the 9 résumés gained one verbatim master bullet (origin `master`), written by the owner, not the model. No other wording changed.
- **Efficiency:** 0 model calls, 1–2 extra renders per generation.

### Follow-ups (not done)

- The V2 system prompt still says "Do not apply per-section bullet quotas", and the V1 internship guidance suggests "1 inline … for a compact project, 2–3 for a featured project". This invites the mixes the policy now corrects. Aligning the prompts would mean fewer corrections but is a prompt change, so it needs its own benchmark (excluded here).
- A live re-run of the nine generations (subscription calls) would measure the policy together with real reserves.
