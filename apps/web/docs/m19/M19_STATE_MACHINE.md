# M19 — Package state machine

Table `application_packages` (migration `20270115000000_m19_quick_apply`). Package state is separate from the employer application status (`applications.submission_status`) and from `applications.preparation_status` (still set by the Studio tasks).

## Package status
```
            request (idempotent; one live package per application)
                 │
                 ▼
            preparing ──(résumé task failed/cancelled)──► failed ──retry──► preparing
             │   │  └──(owner cancels)──► cancelled
             │   ▼ résumé bound, reviews/letter terminal (or waitForCritique=false)
             │ review_ready ◄──(bound version changed: approval withdrawn)── approved
             │   │  └──approve (revision-bound; Studio approval of each document)──► approved
             │   └──retry failed stage──► preparing
             ▼
   regenerate (explicit, confirmed, revision-bound) ──► superseded  (+ new package, generation n+1)
   approved ──owner confirms submission (markSubmitted)──► submitted
```
Live statuses (`preparing`, `review_ready`, `approved`) are unique per application (partial unique index).

## Stages (derived, never stored separately)
| Stage | Source of truth | Statuses |
|---|---|---|
| Résumé | `resume_run_id` → workflow run; `resume_id` once bound | pending/queued/running/succeeded/failed/cancelled |
| ATS + HM review | `review_run_id` (scheduled by the generation task in its own transaction) | … / `skipped` (auto-review off or provider blocked) / `not_reviewed` (newer version from Studio edit, never reviewed) |
| Cover letter | `letter_run_id`; `cover_letter_id` once bound | … / `skipped` (résumé only) |
| Letter review | `letter_review_run_id` | … / `not_reviewed` |

## Rules
- **Revision**: bumped whenever the bound résumé or letter changes. Approve / regenerate-confirm / documents / submitted-confirm buttons carry it; a mismatch answers "These documents changed" and shows the latest.
- **Follow edits**: after the first binding the package always points at the newest version of each document in the application (Studio edits, applied recommendations, restores). A review is only shown when it belongs to exactly that version (`checkFor`: run result `artifactId` and stored check `artifactId` must equal the bound id).
- **Approval** binds `approved_resume_id/hash`, `approved_cover_letter_id/hash`, `approved_at`, `approved_by` (DB CHECK: all or none). It is withdrawn (event `package_approval_invalidated`) when a bound version changes. The old approved artifacts keep their own `approved_at` (immutable history).
- **Letter binding**: package approval refuses a letter whose `basis.resumeVersionId` is not the bound résumé, and a letter with unconfirmed "needs confirming" statements.
- **Partial success**: a failed letter or critique never fails the package; the ready notice lists failed steps; retry re-queues only failed stages (max 3 per package). Résumé-only packages never wait for a letter.
- **No automatic retries of model work**: a failed run stays failed (usage-limit text is classified, not retried). A crashed lease is reclaimed by the existing Studio worker rules (max 3 attempts). Generation retries replay the journaled provider response when inputs are unchanged (M17 S2).
- **Submission** only via owner confirmation → existing `markSubmitted` (approved versions, DB-trigger pinned). Opening the employer page records `employer_application_opened` only.

## Events (application_events, append-only)
`package_requested`, `package_ready`, `package_approved`, `package_approval_invalidated`, `package_cancelled`, `employer_application_opened` (+ existing `submission_recorded`, `artifact_linked`). Source is `manual` (owner action) or `system`; the channel (`telegram`/`web`) and `observed: true` are in metadata.
