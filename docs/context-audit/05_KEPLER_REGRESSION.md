# 05 — Kepler Communications Regression Case Study (`[V]` RESOLVED)

**Verified from Live Production Database (`DIRECT_URL`, read-only `SELECT`, 2026-12-11) `[V]`**

---

## 1. Exact Production Lineage (`app-9a514de4-bc88-4682-a1a0-d430d3eb6eef`) `[V]`

Target posting: **Kepler Communications — Systems Engineering Intern (May 2027) (8–16 months)**

| Version | Artifact ID | Timestamp (UTC) | Operation / Generator | `base_template` | Summary? | Entries & Bullets | Measured Fill | HM / Qual Score |
|---|---|---|---|---|---|---|---|---|
| **V1** | `res-7030f3a1-...` | `2026-12-10T21:23:12Z` | `fresh_generate` (`direct-v2.1`, `gpt-6.2-sol` medium, 71s) | `intel-direct-v2.1` | **No** | SOAR (6), ATCO (4), ParaGuardian (2), Fridge (1) | **97%** (1 pg) | **HM 72% / Qual 34%** |
| **V2** | `res-b9abde32-...` | `2026-12-10T21:39:55Z` | **Legacy Op 2** (`tailor_resume`, `op: null`, `runGeneration`) | `studio-v1` | **Yes** | SOAR (5), ATCO (modified), **+Alternative Agency**, ParaGuardian (modified), −Fridge | **86%** (1 pg) | **HM 70% / Qual 31%** |

---

## 2. Confirmed Root Cause `[V]`

**Direct V2.1 did NOT cause the Kepler regression.**
- **V1 (`intel-direct-v2.1`)** produced a 97%-filled one-page résumé with **no** summary, **no** Alternative Agency, and full SOAR (6 bullets) + ATCO (4 bullets) + ParaGuardian (2 bullets), scoring **HM 72% / Qual 34%**.
- **V2 (`studio-v1`, `parent_id = V1`)** was produced 16 minutes later by **Operation 2 (`tailor_resume` with `operation: null`, legacy `runGeneration` using `resume-generate-v3`)** via `run-5d56684c-370e-42cb-9cb1-417288403ced`.
- Operation 2 applied 7 proposal changes (`intel:applied:run-5d56684c-...`):
  1. Added a generic `"Professional summary"`.
  2. Cut SOAR from 6 → 5 bullets (dropping SOAR's UKF bullet).
  3. Rewrote ATCO bullets.
  4. Added `"Data Analytics Intern — Alternative Agency"` (irrelevant to spacecraft systems engineering).
  5. Modified ParaGuardian bullets.
  6. Removed Fridge Scanning App.
  7. Modified Technical skills.
- Every single metric regressed: **page fill 97% → 86%**, **HM 72% → 70%**, **Qualification 34% → 31%** — with **no** cross-version evidence-loss guard alerting the owner before applying the proposal.

---

## 3. Architectural Lesson & Fix `[V][I]`

1. **Legacy Operation 2 (`runGeneration` / `resume-generate-v3`) is incompatible with Direct V2.1 quality standards** (it re-introduces generic summaries, irrelevant entries, and evidence loss).
2. **M18D.3 (`lib/intelligence/evidence-ledger.ts`)** is now wired into `tasks.ts` to compute `compareResumeEvidence(previous, next)` and detect high-value quantified & unquantified losses (such as SOAR UKF).
3. **Next surgical fix:** Ensure Operation 2 AI revisions also enforce internship summary suppression and surface `compareResumeEvidence()` warnings before applying proposals.
