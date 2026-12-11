# M18 — Owner Actions & Required Authorizations

No production database records, migrations, feature flags, workers, or paid/subscription extraction jobs were modified during M18 local implementation. The following bounded actions require explicit owner execution or approval.

---

## 1. Run Read-Only Production Diagnostics (Closes `[B]` Sandbox Blockers)
Run from a local host shell with access to `DIRECT_URL` and `D:\Side Projects\ProRez\prod-ca-2021.crt`:
1. **Kepler Lineage:** Run the SQL query in `docs/context-audit/05_KEPLER_REGRESSION.md` to retrieve exact Kepler V1/V2 `resume_artifacts`, `document_checks`, and `workflow_runs`.
2. **M16 Live Counts:**
```sql
SELECT
  (SELECT count(*) FROM repositories) AS linked_repos,
  (SELECT count(*) FROM repository_snapshots WHERE status = 'complete') AS indexed_snapshots,
  (SELECT count(*) FROM repository_analyses WHERE status = 'valid') AS valid_analyses,
  (SELECT count(*) FROM contributions WHERE state = 'needs_review') AS pending_proposals,
  (SELECT count(*) FROM contributions WHERE state = 'approved') AS approved_contributions,
  (SELECT count(*) FROM contributions WHERE origin IN ('ai_extracted', 'github_deterministic')) AS github_contributions;
```

---

## 2. Authorize Production Evidence Reconciliation (M18B.2)
Inspect `apps/web/scripts/letter-cl-b-evidence.ts` (7-op manifest `f559438a03b4609d`):
- **Already confirmed by owner (do not re-ask):**
  - **ATCO:** Single Power Automate redesign (Power Platform Solutions + single-responsibility child flows + recursive/OOP-like patterns) → ~2 min to 15 s runtime, 2–3 GB to <600 MB memory, ≥3 h to ~4–5 min personal debugging turnaround (separate from 3-week Power Apps delivery).
  - **ParaGuardian:** Garmin-sponsored university capstone, sole software developer, multidisciplinary team (hardware not auto-attributed), eligible for Engineering Experience, not Garmin employment.
  - **SOAR:** Preserve UKF, apogee predictor, simulation, calibration, static-fire visualization; never attribute Javier's DMA/FreeRTOS-notification/KDTree work to owner or ParaGuardian.
- **Genuinely Remaining Open Questions (from `OWNER_REVIEW_SOAR_ATCO.md`):**
  1. **ATCO A1 / A2 / A6:** Restore SharePoint bullet? Confirm "2 weeks" baseline for Power BI dashboard? Drop ArcGIS if no bullet supports it?
  2. **SOAR B1 / B2 / B8:** UKF platform (STM32 C++ vs Python) & accuracy? Restore "270 KB" heap figure on apogee predictor? Spaceport 1st place category?
  3. **Alternative Agency C1:** Confirm employer name (Alternative Agency vs Head Starter AI) and start month (June vs July 2024) — currently blocks the entry.
  4. **ParaGuardian Fusion Status:** Confirm via repo check whether sensor-fusion pipeline is still `planned`/`designing` or now `implemented`.
- **Authorization Needed:** Approval to apply the reconciled manifest (recomputed hash after any open-question answers) to production after a `pg_dump` backup.

---

## 3. Authorize Bounded M16 GitHub Repository Extraction (M18B.3)
- **Prerequisites:** Read-only fine-grained PAT (`PROREZ_GITHUB_*_TOKEN`, separate from M5 `GITHUB_TOKEN`/`GH_TOKEN`); enable `PROREZ_REPO_SYNC_ENABLED=true` and `PROREZ_REPO_AI_ENABLED=true` in `.env.supabase.local`; confirm no sponsor-restricted/confidential code is transmitted.
- **Proposed Bounded Extraction Plan (Priority Order):**
  1. **ParaGuardian** (software subsystems only; pin current `main` SHA): 1 overview + ≤3 subsystem calls (Codex `gpt-6.2-sol` medium), ceiling 80k in / 30k out tokens (~5–7 min).
  2. **SOAR** (avionics/telemetry/simulation subsystems authored by owner; pin `main` SHA): 1 overview + ≤4 subsystem calls, ceiling 100k in / 35k out tokens (~6–9 min).
  3. **ProRez** (Studio/Intelligence subsystems; pin `main` SHA): 1 overview + ≤3 subsystem calls, ceiling 80k in / 30k out tokens (~5–7 min).
- **Rule:** Deterministic indexing runs first (0 model calls); semantic extraction runs only on owner-selected subsystems with explicit per-repo budget caps and `needs_review` proposals.

---

## 4. Populate Voice Profile & Recompute CL-B Validation Plan (M18E.5 / E.7)
- Populate `letterPreferences.voiceProfile` via Studio UI (`/jobs/[jobId]/apply` → Letter Settings) with confirmed reusable motivations, engineering interests, stories, and phrases to avoid.
- **Do NOT run old approval hash `41fbc7bb86609a7e`** (computed with empty Voice Profile and 300k/90k ceilings). After populating Voice Profile and reconciling evidence, recompute the plan hash and authorize a reduced 3-call smoke test (using retained CL-A baselines) before enabling `PROREZ_LETTER_WRITER=v2` and `PROREZ_LETTER_REVIEW=v2`.

## 5. Security Housekeeping
- Rotate the Supabase database password (`CONTEXT.md:42`).
