# M21 Authorized Quick Apply — Foundation

Date: 2026-12-14 · Status: `[V]` offline foundation implemented behind disabled flags (`PROREZ_M21_AUTHORIZED_APPLY`, `PROREZ_M21_AUTO_SUBMIT` both OFF by default). No production automatic submission is active.

## Architecture (extends M19/M20; no competing system, no extra migration)

Authoritative state is persisted inside Supabase `application_packages.handoff.m21` using atomic `jsonb_set` updates (no SQLite dependency, no new tracker table).

| Component | Source (`apps/web/lib/quick-apply/m21/`) | Status | Summary |
|---|---|---|---|
| Feature flags | `config.ts` | `[V]` | `PROREZ_M21_AUTHORIZED_APPLY` and `PROREZ_M21_AUTO_SUBMIT` both default OFF. Auto-submit requires both flags. `M21_DAILY_RESUME_GENERATION_TARGET = 10` is a generation capacity target only (never blanket submission authorization). |
| 7.1 Portal preflight | `preflight.ts` | `[V]` | Reusable, strictly read-only preflight (`evaluatePortalPreflight`, `runPackagePortalPreflight`, 0 AI calls). Detects open/closed status, Wave 1 ATS support, auth/CAPTCHA blockers, required docs, profile vs Answer Bank coverage, missing material answers, consent/attestation fields, unsupported controls, and whether automated submission is technically permitted. Prevents document generation on closed postings (`shouldGenerateDocuments: false`). |
| 7.2 Complete application snapshot | `snapshot.ts` | `[V]` | `buildApplicationSnapshot` + `saveApplicationSnapshot` captures employer & job identity, verified destination origin, exact approved document versions/hashes/file SHA-256s, sorted proposed answers, disclosures, consent decisions, unresolved questions, auth status, preflight summary, submission readiness, snapshot version, and canonical SHA-256 `integrityHash`. Saving a newer snapshot automatically invalidates any prior authorization. |
| 7.3 Approval-bound submission authorization | `snapshot.ts` | `[V]` | `authorizeApplicationSnapshot` + `verifySubmissionAuthorization` + `invalidateM21Authorization`. Explicitly rejects résumé-only approval (`explicitCompleteApplicationApproval` required), unresolved questions, consent blockers, document drift, cross-user, wrong-employer, wrong-origin, stale revision, expired, tampered, or replayed authorizations (`timingSafeEqual`). Studio document edits automatically invalidate active M21 authorizations via `advancePackage`. |
| 7.4 Submission execution foundation | `executor.ts` | `[V]` | Provider-specific `SubmissionAdapter` interface + `executeAuthorizedSubmission` behind disabled `PROREZ_M21_AUTO_SUBMIT`. Atomic single-use claim in Supabase before execution. Strictly distinguishes 4 outcomes: `submitted` (pins versions via `markSubmitted`), `not_submitted`, `outcome_unknown` (locks automatic retries and re-authorization until owner verifies on employer portal), and `human_intervention_required` (records M20E assist state). Tested offline with `createSyntheticSubmissionAdapter`. |
| 7.5 Telegram integration & blocker notifications | `../messages.ts`, `../blockers.ts` | `[V]` | `m21PanelLines` renders compact preflight, unresolved-question, authorization, and submission-outcome lines in place on the single Telegram v2 application panel. `quickApply.notifyBlockers` (`notifyActionableBlocker`) sends at most 1 persistently deduplicated notification per distinct actionable blocker (`authentication`, `captcha`, `consent`, `unresolved_answers`, `unsupported_controls`), surviving worker restarts and calendar days without re-alerting unchanged blockers (`tests/db/telegram-blockers.db.test.ts`). |

## Security race hardening (verified in `tests/db/m21-authorized-apply.db.test.ts`)

- **Concurrent workers:** atomic PostgreSQL `UPDATE ... WHERE status = 'authorized'` ensures exactly 1 worker claims execution; competing workers fail closed (`replayed_or_conflict`) with 0 extra adapter calls.
- **Mid-execution approval revocation / document edit:** re-verifies package status, revision, approved document hashes, and `authorization.status === 'consuming'` immediately before `adapter.executeSubmit()`; aborts as `not_submitted` if revoked.
- **Unexpected employer navigation:** validates `observedUrl` against `urlInBinding(observedUrl, binding)` before submit; aborts as `not_submitted` if navigated outside the authorized posting.
- **Post-approval required question changes:** checks `observedRequiredQuestions` against authorized snapshot answers; pauses as `human_intervention_required` if new required questions appear.
- **Worker crash mid-submission:** `authorization.status === 'consuming'` blocks automatic retry (`outcome_unknown_locked`) and `reconcileInterruptedExecution` transitions to `outcome_unknown` (`retryAllowed: false`) for manual verification.
- **Binary review summary:** `buildBinaryReviewSummary` exposes the complete-application review contract (`"Everything looks good"` / `"Needs improvement"`).

## Database efficiency measurements (Phase 8, synthetic `prorez_test`)

| Operation | Prisma model queries | Estimated response bytes | Notes |
|---|---:|---:|---|
| `runPackagePortalPreflight` (unscanned) | 1 | 220 B | Narrow `JobPosting` select only; skips profile & Answer Bank |
| `runPackagePortalPreflight` (scanned, 2 fields) | 4 | 666 B | Narrow `JobPosting`, `MasterResume`, `Experience`, scoped `bankFor` |
| `saveApplicationSnapshot` | 1 (+1 raw `jsonb_set`) | 138 B | Narrow check + atomic `jsonb_set` + `pg_notify('prorez_wake', 'packages')` |
| `authorizeApplicationSnapshot` | 2 (+1 raw `jsonb_set`) | 2,551 B | Narrow select + atomic `jsonb_set` + audit `ApplicationEvent` |
| `dashboardApplicationQueue` (M20E, 1 pkg) | 2 | 2,520 B | Narrow `ApplicationPackage` + `JobPosting` selects; 0 queries when empty |
| `runPackageCoordinator` (idle, Telegram v2) | 2 (+1 raw claim) | 4 B | Zero idle package/evidence/document-check hydration |
| `notifyActionableBlocker` (first / dedup repeat) | 4 / 3 | 147 B / 136 B | Narrow prefs + job lookup; persistent `notification_outbox.dedupe_key` dedup |
| `executeAuthorizedSubmission` (synthetic) | 6 (+2 raw `jsonb_set`) | 5,073 B | Atomic single-use claim + `markSubmitted` version pinning |

## Safety and remaining gates `[B]`

- Production automatic submission remains **disabled** (`PROREZ_M21_AUTHORIZED_APPLY` and `PROREZ_M21_AUTO_SUBMIT` unset).
- Live provider adapters (Greenhouse, Ashby) will require separate implementation, security review, and explicit owner authorization after M20 live Stage 2 succeeds.
- Lever postings with hCaptcha/Cloudflare challenges remain strictly human-submitted.
