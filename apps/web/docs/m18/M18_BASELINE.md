# M18A — Production Baseline & Operational Safety (`[V]` LIVE-VERIFIED)

**Audited Commit:** `83bf26a3f57cdc722883beaf5d43bf5d2cdc22f8` (`83bf26a added in some fixes to the resume studio`) `[V]`  
**Date:** 2026-12-11

---

## A1. Source State & `apps/web/debug.log` `[V]`
- Telegram technical-internship changes, Cover Letter CL2–CL4, and `docs/context-audit/` are all committed in `83bf26a`.
- `apps/web/debug.log`: 14 lines / 2,004 bytes, **0 secrets / 0 PII** (Windows Chromium ANGLE/Vulkan + DNS warnings). Ignored in `apps/web/.gitignore` `[I]`.

## A2–A3. Live Production Counts & Configuration (`DIRECT_URL` Read-Only `SELECT`, 2026-12-11) `[V]`
- **Production DB Counts:** `linked_repos: 0`, `indexed_snapshots: 0`, `valid_analyses: 0`, `pending_proposals: 3`, `approved_contributions: 65`, `github_contributions: 0`, `apps: 15`, `resumes: 29`, `letters: 14`, `jobs: 189`.
- **`.env.supabase.local` Flags:** `PROREZ_INTEL_GENERATOR=direct-v2.1`, `PROREZ_INTEL_REVIEW_ENGINE=v3`, `PROREZ_INTEL_CRITIQUE=separate`, `PROREZ_INTEL_EVIDENCE=structured`, `PROREZ_INTEL_ELIGIBILITY=expanded`, `PROREZ_INTEL_CORRECTIVE_PASSES=0`, `PROREZ_INTEL_DEFAULT_MODE=professional`, `PROREZ_INTEL_SOL_MODEL=gpt-6.2-sol`, `PROREZ_STUDIO_FALLBACK=none`, `PROREZ_TELEGRAM_ENABLED=true`, `PROREZ_DISCOVERY_ENABLED=false`. `PROREZ_LETTER_WRITER`, `PROREZ_LETTER_REVIEW`, `PROREZ_REPO_SYNC_ENABLED`, `PROREZ_REPO_AI_ENABLED` unset (inactive).

## A4. Kepler Communications Lineage (`app-9a514de4-bc88-4682-a1a0-d430d3eb6eef`) `[V]`
- **V1 (`res-7030f3a1-...`, 2026-12-10 21:23:12Z):** `fresh_generate` (`intel-direct-v2.1`, `gpt-6.2-sol` medium, 71s). 1 page measured, **97% fill**, `has_summary: false`, no Alternative Agency, SOAR (6) + ATCO (4) + ParaGuardian (2) + Fridge (1). Review: **HM 72% / Qual 34%**.
- **V2 (`res-b9abde32-...`, 2026-12-10 21:39:55Z):** **Legacy Operation 2** (`tailor_resume`, `op: null`, `base_template: "studio-v1"`, `parent_id: V1`, `run-5d56684c-...`). Applied 7 changes: added `"Professional summary"`, added `"Data Analytics Intern — Alternative Agency"`, cut SOAR 6 → 5 (dropped UKF), modified ATCO & ParaGuardian, removed Fridge. Regressed every metric: **fill 97% → 86%**, **HM 72% → 70%**, **Qual 34% → 31%**.
- **Conclusion:** Direct V2.1 did **not** cause the Kepler regression; legacy Operation 2 (`runGeneration` / `resume-generate-v3`) did.
