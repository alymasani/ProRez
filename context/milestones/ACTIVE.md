# Active milestone: M20 Autofill and Answer Bank

**Goal:** a reliable, deterministic-first Chromium extension that fills employer application forms from verified profile facts and confirmed Answer Bank answers. It attaches only approved documents and never submits.

**Status:** Resumed as the active milestone following M20.1 closure (2026-12-14; 7-day Supabase egress observation runs in parallel and does not block M20/M21). Next major development priority after M20: **M21 Authorized Quick Apply** (binary-review contract in `context/DECISIONS.md`).

Plan and brief: `apps/web/docs/m20/M20_PLAN.md`. Owner to-dos: `apps/web/docs/m20/M20_OWNER_ACTIONS.md`. Module: `context/modules/autofill.md`.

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
| L1 | Stage 1 live scan-only on 1–2 postings each for Greenhouse, Ashby and Lever | `[V]` 2026-12-13 `43a35a4`; D7–D10 fixed and rescanned 2026-12-14 (`d871223`, same approved list); D11 partly (Ashby Yes/No → `custom`, never operated); D12 known (Lever hCaptcha) |
| L2 | Stage 2 live fill and attach, no submission | `[V]` offline (`31d4b9c`, extension e2e 10/10); live `[B]` owner authorization, plan in `M20_OWNER_ACTIONS.md` §4 |
| P | Production migration and `PROREZ_EXTENSION_IDS` | `[B]` owner authorization |
| C | M20C: semantic Answer Bank and AI answer drafts | `[P]` not started |
| D | M20D: remote access, Telegram hand-off, tracking events | Telegram Option B `[V]` offline behind `PROREZ_TELEGRAM_PANEL=v2` (`267398d`), off in production; remote access `[P]` |
| E | M20E: resumable applications, employer-auth states | `[V]` offline (`0aa2105`): page classifier, pause/resume with the same approved documents, server-checked access reports, queue, Telegram panel line; state in `handoff.assist` (no migration). Dashboard queue UI `[P]`; live sign-in observation `[B]` |

## Next task
Live Stage 2 needs owner authorization: the production M20 migration, `PROREZ_EXTENSION_IDS` and one approved package per provider (`M20_OWNER_ACTIONS.md` §4).

Without authorization:
- build the M20E dashboard queue view on `assistQueue` (`lib/quick-apply/assist.ts`);
- add a Greenhouse react-select reader (D11) that reports options without operating the widget.

Long-term target: the Quick Apply binary-review contract in `context/DECISIONS.md` (2026-12-14). It is not active.
See `STATE.md` → "Next".
