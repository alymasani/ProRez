# M20 Native Application Autofill and Answer Bank: plan and status

Status 2026-12-12: **M20A done, M20B deterministic vertical slice done offline, release-candidate regression and security pass done.** Autofill is off by default (`PROREZ_EXTENSION_IDS`). Nothing is committed, migrated to production, deployed or exposed on a network. 0 model calls.

The order is: deterministic profile facts first, then confirmed Answer Bank answers, then (later, M20C) evidence-grounded AI drafts only for new written questions. Final submission is always manual. Manual Simplify use is unchanged; there is no Simplify integration.

## Stages

| Stage | Scope | Status |
|---|---|---|
| M20A | Upstream review, ATS distribution, offline POC, MV3 extension, secure application-bound sessions | **Done (offline)** |
| M20B | Field descriptors, deterministic resolver, widgets with read-back, Wave 1 adapters, exact document delivery, Answer Bank v1, sensitive policy, side panel | **Vertical slice done on synthetic fixtures; adversarial suite and full regression pass.** Adapters still need live read-only confirmation |
| M20C | Semantic matching benchmark, AI-written answers (M16 evidence + Voice Profile), learning UX, Wave 2 (SmartRecruiters, then Workday) | Not started |
| M20D | Tailscale evaluation, Telegram continuation, tracking hooks, live acceptance | Not started; every live or network step needs owner approval |

## Vertical slice (all 9 steps, verified by `npm run test:e2e:extension`)

1. Existing approved M19 package (seeded into the disposable `prorez_e2e` DB with exported PDFs).
2. Authorized local extension session: pairing code from `/settings/extension`, then a session bound to the package, its revision, the approved artifacts and the exact posting.
3. Synthetic employer application: a React form served on a routed `job-boards.greenhouse.io/acmerobotics/jobs/4200001` URL. No employer site is contacted.
4. Deterministic field mapping.
5. Confirmed Answer Bank lookup.
6. Exact approved document retrieval.
7. Verified attachment, with manual fallback.
8. Side panel review.
9. No automatic submission.

## Next steps (recommended order)

1. Owner: approve the isolated M20 commit, then the production migration `20270120000000_m20_autofill` (additive, rehearsed), then set `PROREZ_EXTENSION_IDS`. See `M20_OWNER_ACTIONS.md`.
2. Owner-authorized **read-only** inspection of 1–2 live postings per Wave 1 provider (Greenhouse, Ashby, Lever). Use script-stripped, sanitized captures kept outside Git, to confirm the adapter selectors and the upload acceptance signals.
3. Owner-authorized live mutation test on one posting per provider: fill and attach without submitting. Only after that, claim "verified support".
4. M20C: an exact/alias/trigram benchmark on the owner's real questions before any embedding work. Then the AI-draft lane through the existing provider router (Codex Sol Medium baseline, no metered fallback).
5. Wave 2: SmartRecruiters (7 relevant jobs), then Workday (2).
