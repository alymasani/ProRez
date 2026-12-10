# Final live Resume Studio workflow acceptance: plan (prepared; NOT approved; 0 calls)

> **Superseded for execution by the preflight output `STUDIO_ACCEPTANCE_PLAN.md` / `.json` (2026-12-10, `scripts/studio-acceptance.ts plan`):** exact hourly generation/ATS hashes, HM contract, fingerprint, approval hash and commands. This page keeps the rationale.

**Goal:** one end-to-end run of the real Studio workflow (web app + background worker), using the production code paths and flags set only for this run:

generation → automatic critique → recommendation application → automatic reassessment → version comparison → approval → export.

## Environment
- **App:** local web app and worker (`npm run dev` / `npm run worker`) against a new scratch database `prorez_studio_acc` on 127.0.0.1:5433. It is cloned from the `prorez_affirm` scratch copy of your records. Production data and production flags are not touched.
- **Run-only flags:**
  - `PROREZ_INTEL_GENERATOR=direct-v2.1`
  - `PROREZ_INTEL_REVIEW_ENGINE=v3`
  - `PROREZ_INTEL_CRITIQUE=separate`
  - `PROREZ_STUDIO_FALLBACK=none`
  - `OPENAI_API_KEY` unset
  - The expanded evidence-eligibility policy is part of the Direct V2.1 path; it has no separate flag.
- **Model:** Codex gpt-6.2-sol, medium effort.
- **Posting:** GDMSI embedded (the same posting file as the acceptance run).
  - Its interpretation and HM behaviour are already measured.
  - It has unresolved eligibility items (clearance, work eligibility), which test that readiness does not block on them.
  - This is a fresh Direct V2.1 generation in the Studio path, not a benchmark artifact.

## Calls (4 provider attempts at most, 1 attempt each, no retry, no fallback)

| # | Step | Trigger | Expected input / output | Cap in / out |
|---|---|---|---|---|
| 1 | Direct V2.1 generation | "Generate" in Studio | ≈21.4k / ≈5k (embedded V2.1 measured 21,361 / 4,873) | 30k / 12k |
| 2 | ATS interpretation (ats-context-v2.1) | Automatic critique after generation | ≈20k / ≈9k (measured 19,962 / 9,212) | 30k / 12k |
| 3 | Independent HM review (hiring-review-v3.1) | Automatic critique | ≈24.5k / ≈5–6.5k | 34k / 10k |
| 4 | HM reassessment of the edited version | Automatic follow-up review after applying recommendations | ≈24.5k / ≈5–6.5k | 34k / 10k |

- **Ceilings:** 128,000 input and 44,000 output including reasoning. Stop at the first failure or refusal. Expected about 90k input and 27k output.
- **Not a model call:**
  - Reassessment reuses the cached interpretation (cache-key check) and recomputes qualification deterministically.
  - Approval, version comparison and PDF/DOCX export.
- **Request hashes:**
  - Calls 1 and 2 can be computed exactly before the run.
  - Calls 3 and 4 depend on the generated and edited documents. The plan fixes their system text, rubric and evidence policy plus a size bound, and the run refuses either one above its bound or cap.
  - The hashes, implementation fingerprint and approval hash come from a 0-call preflight that does not exist yet (`scripts/studio-acceptance.ts plan`). It would seed `prorez_studio_acc`, then capture call 1 through the Studio task path (`tasks.ts`, direct provider, capturing) and call 2 through `runAtsContext`. **It needs to be built before approval (offline, 0 calls).**

## Procedure
1. **Preflight (0 calls):**
   - clone the DB; seed the job and application;
   - capture the hashes;
   - write `docs/m17/STUDIO_ACCEPTANCE_PLAN.{md,json}`;
   - verify that the flags and the 4-attempt ledger are in place.
2. **Generate** (call 1). Pass when:
   - the raw response is journaled before any processing;
   - a version is created and rendered (measured PDF, 1 page);
   - the fact guard shows 0 blocking.
3. **Automatic critique** (calls 2 and 3). Pass when:
   - the critique starts without user action;
   - the review is current for version 1;
   - the HM request carries no ATS statuses, scores or keywords;
   - qualification is assessed with a decomposition and unknownShare, labelled provisional per the proposal;
   - readiness blockers come only from the fact guard, parse failure or confirmed-unmet eligibility; clearance and work eligibility show as unresolved, not blocking.
4. **Apply** all auto-applicable recommendations that don't conflict, in one selection, including any replacement pair. Pass when:
   - there is one new immutable version (v2);
   - the guard is re-run, with 0 blocking;
   - no stale review appears as current for v2.
5. **Automatic reassessment** (call 4). Pass when:
   - there is no ATS interpretation call (cache hit is logged);
   - qualification is recomputed for v2;
   - the HM review is current for v2;
   - the v1 review stays attached to v1.
6. **Version comparison** v1 ↔ v2. Pass when the diff matches the applied operations.
7. **Approve and export** PDF and DOCX (0 calls). Pass when:
   - the export is of the approved version;
   - text extraction checks pass;
   - the file hashes are recorded.

**Stop rules:** any refusal, cap breach, extra provider attempt, missing raw journal entry, or stale review shown as current ends the run. Nothing is retried.

**Evidence returned:** per-call tokens, latency, raw journals, version ids, screenshots of each step, export files and checks, the cache log, and the final report.

## Not covered (already tested offline)
Critique-failure retry with raw replay, stale-review races, scoped AI editing, combined critique, and Cover Letter Studio.
