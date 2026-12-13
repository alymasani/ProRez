# Composition v2.1: profiles, calibration and live validation (2026-12-13)

Commits: `ebb7c6a` (profiles, calibration, template cache tag), `a5dba55` (coverage fallback, live harness), `50f7815` (ownership guard). Follows `composition-v2-2026-12-12.md`.

## Structural profiles
Each profile is a preferred allocation by coverage rank, inside hard bounds. It is not a quota.

| Profile | Experience, by rank | Projects, by rank | Project format |
|---|---|---|---|
| Balanced | 3–3–3 | 2–2 | auto |
| Experience-focused | 4–3–3–2 | 2 | auto |
| Project-focused | 3–2 | 3–3–3 | prefer detailed |
| Specialist | 4–4–3 | optional | prefer inline |

**Hard bounds:**
- Every experience entry has 2–4 bullets. v2.0 let a "flagship" entry keep 5, which broke the owner's rule.
- Detailed projects have 2–4 bullets; inline projects have 1.
- One project format per résumé.
- One page, with no clipping.

**How a preference acts:**
- Rank 0 is the entry whose removal loses the most job coverage.
- Display order never changes.
- On overflow, bullets above an entry's preference are cut first (weakest value first, never by position or length).
- Free space goes to the highest-ranked entries up to their preference, then up to the bound. Only distinct, valuable, verified material is added.
- A strong bullet above its preference stays when the page has room, and is recorded as a deviation.
- Nothing is padded to reach a preference.

**Adding a profile:** `registerProfile(definition, rule)` in `lib/intelligence/composition-v2.ts`. The writer, the evidence engine and the templates don't change.

## Profile selection and calibration `[H]`
**Signals** (from the deterministic qualification score with the cached ATS interpretation):
- Project share: the coverage lost when all projects are removed.
- Each experience's share: the coverage lost when that entry is removed.
- Top-two concentration: the top two experience shares over all experience shares.

**Rules, checked in order:**
1. Project-focused: project share ≥ 0.30.
2. Specialist: project share < 0.25 and top-two concentration ≥ 0.75.
3. Experience-focused: project share ≤ 0.10.
4. Otherwise Balanced.

**Calibration** (the nine frozen benchmark résumés):

| Job | Project share | Top-two concentration | v2.0 profile | v2.1 profile |
|---|---|---|---|---|
| Backend (3 writers) | 0.32–0.47 | 0.74–0.91 | Project-focused | Project-focused |
| Embedded (3) | 0.13–0.22 | 0.77–0.79 | Balanced | Specialist |
| ML/data, Sol | 0.34 | 1.00 | Project-focused | Project-focused |
| ML/data, Astra (2) | 0.15 | 0.86 | Balanced | Specialist |

**Reading the calibration:**
- v2.0's Specialist rule (one experience ≥ 0.5) never fired: the most any experience carried was 0.26. v2.1 picks Specialist for embedded, which is where the owner expected it.
- Project shares split cleanly between 0.22 and 0.32. Backend Astra Medium (0.32) sits close to the 0.30 line.
- Top-two concentration barely separates anything: with 3–4 experiences it is naturally high (0.74–1.0). The Specialist rule is therefore driven mostly by project share.
- This is nine documents over three jobs. The thresholds stay `[H]` until more jobs are scored.

**Without a cached ATS interpretation:**
- Cuts now use the deterministic v1 ATS score.
- That score saturates (projects 0%, top two 100%), so it would pick Specialist for every job. The profile therefore stays Balanced in that case.

## Offline comparison (0 model calls, the nine saved résumés)

| Mean over 9 | Original | v1 | v2.0 | v2.1 |
|---|---|---|---|---|
| **Classic template (as frozen)** | | | | |
| Rule breaks / mixed projects | 5 / 3 | 0 / 0 | 0 / 0 | 0 / 0 |
| Qualification (min) | 41.67 (34) | 41.78 (35) | 41.78 (35) | 41.78 (35) |
| Requirements shown | 9.44 | 9.44 | 9.44 | 9.44 |
| Fill (min) | 0.979 (0.93) | 0.956 (0.918) | 0.965 (0.93) | 0.965 (0.93) |
| Retention: metric / mechanism / top-quartile | — | 0.96 / 0.96 / 0.97 | 1 / 1 / 1 | 1 / 1 / 1 |
| **Jake's template** | | | | |
| Rule breaks | 5 | 0 | 0 | 0 |
| Qualification (min) | 41.67 (34) | 41.78 (35) | 41.78 (35) | 41.78 (35) |
| Fill (min) | 0.942 (0.911) | 0.933 (0.898) | 0.933 (0.898) | 0.933 (0.898) |
| Retention (all three) | — | 1 / 1 / 1 | 1 / 1 / 1 | 1 / 1 / 1 |

**Findings:**
- The frozen benchmark used the **Classic** template. It took the template from the cover-letter preference. Jake's is the default and the only supported template, so v2.1 was also measured in Jake's.
- Jake's sets type at 9.9 pt against Classic's 10.8 pt, so none of the nine overflow. All three composers then give identical content.
- The saved runs have no reserve bullets, so the new allocations cannot add anything offline. v2.1 changes only the profile labels and the recorded preferences here.

## Live validation (3 writer calls, owner-approved 2026-12-13)

**Setup:**
- Model: `gpt-6.3-astra`, medium effort. The served model was independently reported in all 3 runs (`modelVerified`).
- Flags on for these runs only: `structure-v2` (v2.1) and prompt `structure-pref-v2`.
- Template: Jake's. Inputs: the frozen evidence and jobs, with `atsContext: null` as in the original benchmark.
- Repair calls were refused by the harness, and none were needed.
- Command: `astra-vs-sol-benchmark.ts composition-live`. Private output is in the git-ignored `benchmarks/astra-vs-sol/composition-v2.1/` of the bench worktree.

| Job | Wall time | Input / cached / output / reasoning tokens | 5-hour window | Weekly |
|---|---|---|---|---|
| Backend | 56.9 s | 21,392 / 0 / 2,171 / 0 | window reset during the call | 9 → 9 |
| ML/data | 49.8 s | 22,624 / 0 / 2,247 / 60 | 0 → 1 | 9 → 9 |
| Embedded | 57.8 s | 22,173 / 0 / 2,375 / 98 | 1 → 3 | 9 → 10 |
| **Total** | 164.5 s | 66,189 / 0 / 6,793 / 158 | about 3 points | about 1 point |

**Deterministic comparison** against the original Astra Medium output, both rendered in Jake's:

| Job | Qualification | Requirements shown | Fill | Bullets (metric / mechanism) | Experience / projects | Mean / max words per bullet | Guard blocks |
|---|---|---|---|---|---|---|---|
| Backend: original → new | 34 → 33 | 5 → 5 | 0.956 → 0.988 | 13 (3/8) → 15 (4/8) | [2,3,1,2]/[2,2] → [4,4,2]/[2,2] | 22.2 / 29 → 24.9 / 41 | 0 → 0 |
| ML/data | 39 → 36 | 8 → 7 | 0.955 → 0.986 | 14 (2/6) → 15 (3/8) | [3,3,2,2]/[1,2] → [4,4,2]/[2,2] | 21.5 / 28 → 22.1 / 44 | 0 → 0 |
| Embedded | 55 → 48 | 17 → 16 | 0.929 → 0.968 | 15 (4/7) → 14 (3/8) | [4,4,4]/[1,1] → [4,2,2,3]/[2] | 21.5 / 28 → 21.1 / 41 | 0 → 0 |

**Where the drop comes from:**
- The writer's draft and the composed résumé score the same in every job: 33, 36 and 48.
- Recomposing each draft offline with the coverage scorer, under v2.1 or v1, also gives 33, 36 and 48.
- So the composer did not cost coverage. The drop comes from what the writer produced under the new prompt, or from run-to-run variance. With n = 1 per job, these can't be separated.
- For scale: the original benchmark's Astra Low and Astra Medium runs differed by up to 9 points on the same job (embedded 46 against 55).

**Ownership in these runs:** the frozen evidence predates the attribution fix, so ParaGuardian still reads as team work ("Contributed to …"). This run did not test the fix.

## Writing-quality comparison (not truly blind)
- **Method:** the original and new texts went into unlabelled X/Y files; my verdicts below were recorded before I opened the mapping.
- **Not truly blind:**
  - The random mapping placed the original as X in all three jobs (a 1-in-8 outcome).
  - I had already seen each version's bullet counts, which identify it.
- **Results:**
  - **Backend: new is better.** It goes deeper on relevant work: the 1-million-point pipeline, chunked loading and SharePoint scale. It drops a one-bullet internship that broke the 2–4 rule.
  - **ML/data: new is better.** It adds the ML-based calibration work, which fits the job closely, and uses one project format. The original mixed project formats and spent space on embedded firmware.
  - **Embedded: original is better.** The new version adds an irrelevant data-analytics internship with two bullets, since the 2-bullet minimum applies to any experience the writer includes. It also cuts ParaGuardian from 4 bullets to 3. On the other hand, the original split one Power Automate achievement across two bullets, which the new prompt prevents.
- **Specificity:** quantified results and technical mechanisms were kept or increased in all three. No bullet lost its metric (Power Automate keeps 2 min → 15 s and 2–3 GB → under 600 MB).
- **Long bullets:** some now run to 41–44 words, as the prompt allows.
- **Ownership:** no new ownership problems. All three passed the fact guard with no blocking issues.

## Defects found and fixed
1. **Coverage-blind composition without an ATS context** (`a5dba55`). Fixed with the deterministic fallback for cuts. Production passes the cached ATS context when one exists.
2. **Sole-authorship risk** (`50f7815`). Once an attribution entry was resolved, "solely" and "single-handedly" were no longer blocked. Confirmed per-accomplishment ownership is now kept separate from sole authorship.
3. **Telemetry schema** (`17ea538`, not composition). Columns were declared before production had them. See `context/modules/analytics.md`.

## Recommendation
- **Composition `structure-v2` (v2.1):** ready for owner review, with low risk.
  - It never lost coverage: offline across nine résumés in two templates, and on the three live drafts.
  - It keeps every metric, mechanism and top-quartile bullet, enforces the hard rules, and doesn't rewrite text.
  - It can be turned on independently of the prompt.
- **Prompt `structure-pref-v2`:** not ready.
  - Two of three jobs improved in the comparison above, but qualification fell in all three (by 1, 3 and 7 points), and n = 1 can't separate that from variance.
  - Embedded showed a real pattern: the writer included a low-relevance role, and the minimum of two then pads it.
  - Before turning the prompt on: run a repeat comparison with at least 2 runs per arm on the same jobs, with the cached ATS context, and consider letting the writer omit a low-relevance experience entirely.
- **Both flags stay off.**
