# Active milestone: M20 Autofill and Answer Bank

**Goal:** a reliable, deterministic-first Chromium extension that fills employer application forms from verified profile facts and confirmed Answer Bank answers. It attaches only approved documents and never submits.

**Status:** Production migrations (`20270120000000_m20_autofill` + `20270125000000_ai_usage_telemetry`) applied and verified (`2026-12-14`), Telegram Option B (`PROREZ_TELEGRAM_PANEL=v2`) activated, Greenhouse react-select read-only reader (D11) and M20E dashboard queue UI implemented, 3 live Stage 2 candidate proposals prepared, and **M21 Authorized Quick Apply foundation** implemented offline behind disabled flags. M20.1 7-day Supabase egress billing observation continues in parallel (non-blocking).

Plan and brief: `apps/web/docs/m20/M20_PLAN.md`. Stage 2 proposal: `apps/web/docs/m20/M20_STAGE2_PROPOSAL.md`. Owner to-dos: `apps/web/docs/m20/M20_OWNER_ACTIONS.md`. M21 foundation: `apps/web/docs/m21/M21_FOUNDATION.md`. Module: `context/modules/autofill.md`.

## Acceptance criteria
| # | Criterion | Status |
|---|---|---|
| A | MV3 extension, secure pairing, application-bound sessions, offline vertical slice (9/9 steps) | `[V]` `baab332`, `M20_ACCEPTANCE_RESULTS.md` |
| B1–B3 | Field descriptors, deterministic resolution with abstention, widget primitives with readback | `[V]` unit 65, extension e2e |
| B4 | Greenhouse, Lever and Ashby adapters | `[V]` read live forms (Stage 1, 6 postings, after fixes D1–D6); filling `[PEND]` Stage 2 |
| B5 | Exact approved-document delivery and manual fallback | `[V]` fixtures; `[PEND]` live Stage 2 |
| B6–B7 | Answer Bank (exact, alias, facet), sensitive fields stay manual | `[V]` DB 19, unit |
| B8 | Side panel review UI | `[V]` fixture e2e |
| RC | Adversarial security, regression, migration rehearsal | `[V]` 2026-12-12 (see `M20_SECURITY.md`) |
| L1 | Stage 1 live scan-only on 1–2 postings each for Greenhouse, Ashby and Lever | `[V]` 2026-12-13 `43a35a4`; D7–D10 fixed (`d871223`); D11 Ashby Yes/No → `custom` + Greenhouse react-select read-only reader (2026-12-14, Stage 1 e2e 11/11); D12 known (Lever hCaptcha) |
| L2 | Stage 2 live fill and attach, no submission | `[V]` offline (`31d4b9c`, extension e2e 10/10); live `[B]` owner authorization — 3 candidate proposals in `M20_STAGE2_PROPOSAL.md` |
| P | Production migration and `PROREZ_EXTENSION_IDS` | `[V]` Migration `20270120000000_m20_autofill` applied 2026-12-14; `PROREZ_EXTENSION_IDS=bckkegajekbejppafailgbclppmfmbnl` active and extension paired 2026-12-15 |
| C | M20C: semantic Answer Bank and AI answer drafts | `[P]` not started |
| D | M20D: remote access, Telegram hand-off, tracking events | Telegram Option B (`PROREZ_TELEGRAM_PANEL=v2`) `[V]` **live 2026-12-14**; remote access `[P]` |
| E | M20E: resumable applications, employer-auth states | `[V]` offline (`0aa2105` + 2026-12-14 `/applications` Queue tab on `dashboardApplicationQueue`, narrow projections); live sign-in observation `[B]` |
| M21 | M21 Authorized Quick Apply foundation + Application Profile (`/settings/profile`, province/state alias matching, before/after coverage benchmark) | `[V]` Application Profile live; preflight/snapshot/auth/executor offline behind disabled flags (`PROREZ_M21_AUTHORIZED_APPLY`, `PROREZ_M21_AUTO_SUBMIT` OFF); see `apps/web/docs/m21/M21_FOUNDATION.md` & `M21_AUTOFILL_COVERAGE_ANALYSIS.md` |

## Next task
1. **Owner-gated Affirm live Stage 2 pilot (Option A, `resume_only`):** posting OPEN (`HTTP 200`); package `6e01b91c` and Résumé **v6** (`res-525368eb`) are already approved — export Résumé v6 PDF (`storageKey` currently `null`) at `/jobs/job-cdcfa74f-684f-43d3-8fdb-2609d8c5f1c9/apply` and give explicit disclosure approval before live Autofill fill/attach (never submit). Then repeat for Feathery (Ashby) and EQ Bank (Lever).
2. **After Stage 2 validation:** complete M21 end-to-end integration (authorized `react-select` fill primitive, Answer Bank capture-and-reuse loop, complete-application binary review UI, provider submission adapters after separate security review & approval), keeping automatic submission strictly disabled until approved.
3. **Ongoing (non-blocking):** 7-day Supabase egress billing observation. Resume Studio is frozen.

See `STATE.md` → "Next".
