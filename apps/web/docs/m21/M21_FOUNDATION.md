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
| 7.5 Telegram integration | `../messages.ts` | `[V]` | `m21PanelLines` renders compact preflight, unresolved-question, authorization, and submission-outcome lines in place on the single Telegram v2 application panel when `handoff.m21` exists, preserving the 1-notifying-message review budget. |

## Database efficiency measurements (Phase 8, synthetic `prorez_test`)

| Operation | Prisma model queries | Estimated response bytes | Notes |
|---|---:|---:|---|
| `runPackagePortalPreflight` (unscanned) | 1 | 220 B | Narrow `JobPosting` select only; skips profile & Answer Bank |
| `runPackagePortalPreflight` (scanned, 2 fields) | 4 | 666 B | Narrow `JobPosting`, `MasterResume`, `Experience`, scoped `bankFor` |
| `saveApplicationSnapshot` | 1 (+1 raw `jsonb_set`) | 138 B | Narrow check + atomic `jsonb_set` + `pg_notify('prorez_wake', 'packages')` |
| `authorizeApplicationSnapshot` | 2 (+1 raw `jsonb_set`) | 2,551 B | Narrow select + atomic `jsonb_set` + audit `ApplicationEvent` |
| `dashboardApplicationQueue` (M20E, 1 pkg) | 2 | 2,520 B | Narrow `ApplicationPackage` + `JobPosting` selects; 0 queries when empty |
| `runPackageCoordinator` (idle, Telegram v2) | 2 (+1 raw claim) | 4 B | Zero idle package/evidence/document-check hydration |
| `executeAuthorizedSubmission` (synthetic) | 6 (+2 raw `jsonb_set`) | 5,073 B | Atomic single-use claim + `markSubmitted` version pinning |

## Safety and remaining gates `[B]`

- Production automatic submission remains **disabled** (`PROREZ_M21_AUTHORIZED_APPLY` and `PROREZ_M21_AUTO_SUBMIT` unset).
- Live provider adapters (Greenhouse, Ashby) will require separate implementation, security review, and explicit owner authorization after M20 live Stage 2 succeeds.
- Lever postings with hCaptcha/Cloudflare challenges remain strictly human-submitted.
