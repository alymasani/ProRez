# Active milestone: M20 Autofill and Answer Bank

**Goal:** a reliable, deterministic-first Chromium extension that fills employer application forms from verified profile facts and confirmed Answer Bank answers. It attaches only approved documents and never submits.

Plan and brief: `apps/web/docs/m20/M20_PLAN.md`. Owner to-dos: `apps/web/docs/m20/M20_OWNER_ACTIONS.md`. Module: `context/modules/autofill.md`.

## Acceptance criteria
| # | Criterion | Status |
|---|---|---|
| A | MV3 extension, secure pairing, application-bound sessions, offline vertical slice (9/9 steps) | `[V]` `baab332`, `M20_ACCEPTANCE_RESULTS.md` |
| B1–B3 | Field descriptors, deterministic resolution with abstention, widget primitives with readback | `[V]` unit 65, extension e2e |
| B4 | Greenhouse, Lever and Ashby adapters | `[I]` fixtures only; `[PEND]` live Stage 1 |
| B5 | Exact approved-document delivery and manual fallback | `[V]` fixtures; `[PEND]` live Stage 2 |
| B6–B7 | Answer Bank (exact, alias, facet), sensitive fields stay manual | `[V]` DB 19, unit |
| B8 | Side panel review UI | `[V]` fixture e2e |
| RC | Adversarial security, regression, migration rehearsal | `[V]` 2026-12-12 (see `M20_SECURITY.md`) |
| L1 | Stage 1 live scan-only on 1–2 postings each for Greenhouse, Ashby and Lever | `[V]` offline harness `6af01d3`; `[B]` owner posting list |
| L2 | Stage 2 live fill and attach, no submission | `[B]` separate owner authorization |
| P | Production migration and `PROREZ_EXTENSION_IDS` | `[B]` owner authorization |
| C | M20C: semantic Answer Bank and AI answer drafts | `[P]` not started |
| D | M20D: remote access, Telegram hand-off, tracking events | `[P]` not started |

## Next task
Stage 1 needs the owner's posting list (2 URLs each for Greenhouse, Ashby, Lever); the runbook is `M20_OWNER_ACTIONS.md` §3. Offline readiness is `[V]` (`6af01d3`, 5 Stage 1 e2e tests).
See `STATE.md` → "Next".
