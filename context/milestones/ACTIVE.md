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
| P | Production migration and `PROREZ_EXTENSION_IDS` | Migration `20270120000000_m20_autofill` `[V]` applied 2026-12-14; `PROREZ_EXTENSION_IDS` `[B]` owner approval (verified ID `bckkegajekbejppafailgbclppmfmbnl`) |
| C | M20C: semantic Answer Bank and AI answer drafts | `[P]` not started |
| D | M20D: remote access, Telegram hand-off, tracking events | Telegram Option B (`PROREZ_TELEGRAM_PANEL=v2`) `[V]` **live 2026-12-14**; remote access `[P]` |
| E | M20E: resumable applications, employer-auth states | `[V]` offline (`0aa2105` + 2026-12-14 `/applications` Queue tab on `dashboardApplicationQueue`, narrow projections); live sign-in observation `[B]` |
| M21 | M21 Authorized Quick Apply foundation (preflight, snapshot, authorization, synthetic executor, Telegram lines) | `[V]` offline behind disabled flags (`PROREZ_M21_AUTHORIZED_APPLY`, `PROREZ_M21_AUTO_SUBMIT` OFF); see `apps/web/docs/m21/M21_FOUNDATION.md` |

## Next task
1. **Owner approval for M20 live Stage 2:** approve package documents (Affirm résumé v4; generate/approve packages for Feathery and EQ Bank), enable `PROREZ_EXTENSION_IDS=bckkegajekbejppafailgbclppmfmbnl`, load unpacked extension (`apps/web/extension/dist`), and explicitly authorize live Stage 2 disclosure per posting (`M20_STAGE2_PROPOSAL.md`).
2. **After Stage 2 validation:** extend M21 with live provider preflight/fill verification and owner-approved review UI, keeping automatic submission strictly disabled until separately security-reviewed and approved.
3. **Ongoing (non-blocking):** 7-day Supabase egress billing observation.

See `STATE.md` → "Next".
