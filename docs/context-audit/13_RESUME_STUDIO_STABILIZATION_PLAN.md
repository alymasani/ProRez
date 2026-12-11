# 13 — Resume Studio Stabilization Plan (Proposed — Do Not Implement Until Approved)

This plan prioritizes stabilizing **Phase 1 (Resume Studio + Cover Letter Studio)** using the smallest surgical changes that reuse existing infrastructure.

---

## P0 — Critical Blockers (Do First)

### P0.1 — Reconcile & Commit Dirty Working Tree
- **Problem:** `main` (`1a2a326`) has uncommitted production-live Telegram technical-internship changes (including migration `20270110000000`) mixed with uncommitted Cover Letter CL2–CL4 code `[V]`.
- **Proposed Correction:** Commit the Telegram technical-internship patch and CL2–CL4 in two clean, separate commits (or branches) after owner review.
- **Affected Modules:** `lib/telegram/technical.ts`, `lib/recommend/engine.ts`, `prisma/migrations/20270110000000_*`, `lib/studio/letter-*.ts`, `lib/intelligence/letter*.ts`, `docs/cl/*`.
- **Model Calls:** 0. **Risk:** Low. **Rollback:** `git revert`.

### P0.2 — Fix Attribution Guard Participle Clause False Positive
- **Problem:** Multi-source bullets with participle clauses (`"Designed … and building …"`) are falsely blocked as `attribution_mismatch` (Prod Smoke Backlog #1) `[V][R]`.
- **Proposed Correction:** Extend clause splitting in `lib/profile/attribution.ts` to recognize participial clauses (`and <verb>-ing`) tied to their own cited source.
- **Reused Components:** Existing `checkAttribution()` & `lib/profile/profile.test.ts`.
- **Model Calls:** 0. **Complexity:** Low. **Test:** Add unit regression tests in `lib/profile/profile.test.ts`.

### P0.3 — Apply 7-Op Evidence Reconciliation (ParaGuardian & ATCO)
- **Problem:** ParaGuardian remains guard-blocked and ATCO's modular child-flow root cause is incomplete in production; manifest `f559438a03b4609d` (`scripts/letter-cl-b-evidence.ts`) was applied only to scratch DB `[V][R]`.
- **Proposed Correction:** Obtain owner confirmation on ParaGuardian sole developer status & ATCO/SOAR open items (`OWNER_REVIEW_SOAR_ATCO.md`), then apply manifest `f559438a03b4609d` to production after backup.
- **Model Calls:** 0. **Complexity:** Low. **Rollback:** Pre-apply `pg_dump` backup + idempotent revert.

---

## P1 — Quality Deficiencies

### P1.1 — Validate & Roll Out Cover Letter Studio CL-B
- **Problem:** Production runs CL-A, which drops 8–16 eligible accomplishments, falsely blocks role/employer wording (2/3 baseline), and prints raw board slugs (`gdmsi`, `Rivianvw`) `[V][R]`.
- **Proposed Correction:** Populate `letterPreferences.voiceProfile`, run the approved CL-B validation (`LETTER_CLB_PLAN.md`, 9 calls), and enable `PROREZ_LETTER_WRITER=v2` and `PROREZ_LETTER_REVIEW=v2`.
- **Reused Components:** All CL2–CL4 code (`letter-claims.ts`, `letter-style.ts`, `package-readiness.ts`, `voice-profile.ts`).
- **Model Calls:** 9 (validation). **Rollback:** Unset `PROREZ_LETTER_*` flags.

### P1.2 — Deterministic Reserve-Bullet Page Fitting & Compact Single-Bullet Project Layout
- **Problem:** `PROREZ_INTEL_CORRECTIVE_PASSES=0` leaves no zero-call overflow/underfill recovery, and single-bullet projects cannot render in the compact `**Boardly:** ...` format `[V]`.
- **Proposed Correction:** (a) Add optional `reserveBullets` to `freshResumeOutputSchema` + deterministic swap/trim loop using existing `createChromiumRenderer().measure()`; (b) add a compact single-bullet project branch in `lib/studio/render.ts` and `lib/studio/docx.ts`.
- **Model Calls:** 0 extra. **Complexity:** Medium. **Test:** `lib/studio/pdf-layout.test.ts` + `format.test.ts`.

### P1.3 — Prevent HM Recommendation Oscillation & Allow Partial Skills Apply
- **Problem:** Reassessment does not track accepted trade-offs (suggests reverting just-applied edits), and Skills recommendations with 1 unsupported item fail whole `[V][R]`.
- **Proposed Correction:** Pass a compact list of accepted edit decisions into `hiring-review-v3.1` reassessment; filter out only guard-blocked items when applying Skills recommendations (already partially implemented in `qualification-v2.1`, verify full UI apply path).
- **Model Calls:** 0 extra. **Complexity:** Low–Medium.

---

## P2 — Reliability & Efficiency

### P2.1 — Connect & Index Owner's GitHub Repositories via M16
- **Problem:** M16 repo sync/AI lanes are opt-in and 0 production repos are linked `[R]`, so GitHub-derived accomplishments never enter résumés automatically.
- **Proposed Correction:** Configure read-only `PROREZ_GITHUB_*_TOKEN`, enable `PROREZ_REPO_SYNC_ENABLED=true`, link primary repos via `/resumes/master/repositories`, and run bounded semantic extraction on selected subsystems.
- **Model Calls:** Bounded by explicit per-repo budget.

### P2.2 — Guard Against Prisma Migration FK Reset & Fix ESLint Errors
- **Problem:** `prisma migrate dev` can silently drop M16's 4 PG15 `ON DELETE SET NULL (col)` FKs; 6 pre-existing ESLint errors exist in `scripts/affirm-*.cjs` `[V]`.
- **Proposed Correction:** Add a CI/test check verifying the 4 composite FKs in schema migrations; clean up `scripts/affirm-*.cjs` lint errors.

---

## P3 — Optional Architectural Experiments (Benchmark First)
- **Cross-family critique A/B:** Test Claude Code CLI (`sonnet`) as HM critic against Codex `gpt-6.2-sol` writer to measure self-preference bias.
- **Lightweight pre-gen ATS keyword hint:** Test passing deterministic required-skill terms (0 extra model calls) to Direct V2.1 without reintroducing M15's ATS-link bottleneck.

## Deferred (Later Product Phases)
- **Phase 2:** Telegram Quick Apply, Auto Apply / Simplify Copilot, Application Answer Bank.
- **Phase 3:** Gmail OAuth, email classification (reusing `lib/studio/gemini.ts`), automated status updates.
- **Phase 4:** Interview Intelligence & mock interviews.
- **Phase 5–6:** Application Analytics Dashboard, Master Skills market-demand convergence.
- **Phase 8:** Autonomous Project Builder cross-job coverage & scanner security fixes.
- **Phase 9:** Full purple/indigo frontend overhaul & dedicated PC deployment.
