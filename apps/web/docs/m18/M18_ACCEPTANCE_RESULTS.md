# M18F — Live Experimental Results & Acceptance Status

**Date:** 2026-12-11  
**Experiment Script:** `apps/web/scripts/m18-kepler-exp.ts`  
**Retained Artifacts (gitignored, no PII committed):** `apps/web/docs/m16/m16j/private/m18/kepler-exp/` (`kepler-v1.pdf`, `kepler-m18.pdf`, `summary.json`, `cross-family-judge.json`)

---

## 1. Controlled Kepler Communications Comparison (`[V]` Live Measured)

**Controls:** Identical Kepler Communications JD (`Systems Engineering Intern (May 2027) (8–16 months)`), identical production structured evidence snapshot (`hash=b361c25ac35b`), identical cached `ats-context-v2.1` (`cachedAts=HIT`), Codex `gpt-6.2-sol` (medium).

| Metric | Kepler V1 (Prod Direct V2.1) | Kepler V2 (Prod Legacy Op 2) | M18 Live Run (ATS Guidance + Reserves + Compact) |
|---|---|---|---|
| **Generator / Model** | `direct-v2.1` (`gpt-6.2-sol` med) | Legacy `studio-v1` (Op 2) | M18 `direct-v2.1` + ATS guidance (`gpt-6.2-sol` med) |
| **Model Calls / Latency** | 1 call / 71s | 1 call / 185s | **1 call / 83.3s** (0 retries, 0 extra ATS calls) |
| **Tokens (In / Out / Reas)** | ~21.5k / ~4.6k `[R]` | N/A | **21,738 / 5,070 / 1,133** ($0 ChatGPT plan) |
| **Measured Pages & Fill** | 1 pg / **97%** | 1 pg / **86%** | 1 pg / **93.3%** (`within_target`, 3 free lines) |
| **Professional Summary** | No | **Yes** (regression) | **No** (suppressed) |
| **Entries & Bullets** | SOAR (6), ATCO (4), ParaGuardian (2), Fridge (1) | SOAR (5), ATCO, **+Alt Agency**, ParaGuardian | SOAR (5), ATCO (4), **+Data Analytics (2)**, ParaGuardian (2), Fridge (1 inline) |
| **Omitted Supported ATS Units** | 2 | N/A | **1** (improved) |
| **Utilization Ratio** | 0.75 (9 / 12 record ceiling) | N/A | 0.75 (9 / 12 record ceiling) |
| **Blocking Guard Issues** | 0 (in V1) | N/A | **1** (exposed un-reconciled prod record) |
| **Evidence Preservation vs V1** | Baseline | Dropped SOAR UKF | Flagged `materialLoss: true` (3 high-value losses) |

## 2. Blinded Position-Swapped Cross-Family Evaluation (Claude Code `sonnet`) `[V]`
- **Forward (`A=V1, B=M18`):** `winner: "B"`, `hmA: 72, hmB: 74, atsA: 70, atsB: 73`
- **Swapped (`A=M18, B=V1`):** `winner: "B"`, `hmA: 70, hmB: 74, atsA: 71, atsB: 72`
- **Key Experimental Finding:** Position B won in **both** directions on structure-only comparison, directly confirming **position bias** on near-ties and validating the requirement to always run position-swapped full-text comparisons.

## 3. Remaining Quality Deficiencies Exposed by Live Run
1. **Un-reconciled production evidence & 0 linked M16 repos:** With `linked_repos = 0` and Alternative Agency / ParaGuardian un-reconciled in production, the record ceiling for Kepler is only `12%` and M18 hit `1` blocking guard issue when pulling in `Data Analytics Intern`.
2. **Legacy Operation 2 (`studio-v1`) still reachable in UI:** Caused the actual Kepler V1 → V2 regression; must be upgraded or gated so AI revisions do not re-inject summaries or drop high-value bullets.
3. **CL-B & Full Multi-Role / Manual ChatGPT-Claude Benchmark:** Pending owner's Voice Profile population, production evidence reconciliation, and M16 GitHub ingestion (ParaGuardian, SOAR, ProRez) so all benchmark arms compete on complete, reconciled evidence.
