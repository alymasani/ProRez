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
| C | M20C: semantic Answer Bank and AI answer drafts | Semantic field identification (resolver v2: knowledge base, semantic matcher, batched AI identification, exceptions) `[V]` offline, OFF, committed (`apps/web/docs/m20/RESOLVER_V2.md`); AI answer **drafts** `[P]` not started |
| M22 | Resolver v2 hardening, Cover Letter v4 + Personal Intelligence + reference template, LinkedIn alert discovery | `[V]` offline, committed, all flags off; gates in `apps/web/docs/m22/MILESTONE_REPORT.md` §6 |
| D | M20D: remote access, Telegram hand-off, tracking events | Telegram Option B (`PROREZ_TELEGRAM_PANEL=v2`) `[V]` **live 2026-12-14**; remote access `[P]` |
| E | M20E: resumable applications, employer-auth states | `[V]` offline (`0aa2105` + 2026-12-14 `/applications` Queue tab on `dashboardApplicationQueue`, narrow projections); live sign-in observation `[B]` |
| M21 | M21 Authorized Quick Apply foundation + Application Profile (`/settings/profile`, province/state alias matching, before/after coverage benchmark) | `[V]` Application Profile live; preflight/snapshot/auth/executor offline behind disabled flags (`PROREZ_M21_AUTHORIZED_APPLY`, `PROREZ_M21_AUTO_SUBMIT` OFF); see `apps/web/docs/m21/M21_FOUNDATION.md` & `M21_AUTOFILL_COVERAGE_ANALYSIS.md` |

## Next task
**Auto Apply:** proposed next is A1, safe execution core (offline, flags off) `[P]`, awaiting the owner. See `apps/web/docs/m21/AUTO_APPLY_AUDIT.md` §10–12.

0b. **Résumé quality gate (owner):** review `apps/web/docs/m22/RESUME_QUALITY_GATE.md`; decide threshold calibration; then `report` mode, approve the ≤ 8-call live HM run, then `optimize`.
0a. **Workday traffic policy (owner):** restart the worker so the committed C16 fixes (`94e231c`) take effect; the adaptive source health is committed (off), apply `20270201000000_source_health` after a backup, set `PROREZ_SOURCE_GOVERNOR=workday`, then follow the 14-day plan (`apps/web/docs/m22/ADAPTIVE_SOURCE_HEALTH.md` §6–7).
0. **M22 owner gates:** review/commit, backup + 3 migrations, then flags one workstream at a time (`apps/web/docs/m22/MILESTONE_REPORT.md` §6).
1. **Owner-gated Affirm live Stage 2 pilot (Option A, `resume_only`):** posting verified **genuinely open** (19 questions / 11 required); package `6e01b91c`, Résumé **v6** (`res-525368eb`), and its **auto-prepared SHA-256 PDF** (`c8123bce`, `bce9e2c1...`) are all ready — only explicit owner disclosure approval remains before live Autofill fill/attach (never submit). Then repeat for Feathery (Ashby) and EQ Bank (Lever).
2. **After Stage 2 validation:** separate security review and owner activation decision for `PROREZ_M21_AUTHORIZED_APPLY` / `PROREZ_M21_AUTO_SUBMIT` (Greenhouse & Ashby adapters already verified on synthetic fixtures; Lever stays human-assisted).
3. **Ongoing (non-blocking):** 7-day Supabase egress billing observation. Resume Studio is frozen.

See `STATE.md` → "Next".
