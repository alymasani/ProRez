# M20 handoff — Auto Apply / Application Answer Bank

## Contract M19 provides
For an `application_packages` row with `status = 'approved'` (or `'submitted'`):

| Field | Source |
|---|---|
| Employer application URL | `job_postings.apply_url` (verified https only; never rewritten) |
| Approved résumé | `approved_resume_id` + `approved_resume_hash` (immutable `resume_artifacts` row) |
| Approved cover letter | `approved_cover_letter_id` + hash, or null for `letter_mode = 'resume_only'` |
| Candidate profile | `user_id` → existing profile / master evidence |
| Job metadata | `job_id` → `job_postings` (title, employer, location, description snapshot) |
| Application status | `applications.status` (employer status; separate from package status) |
| Continuation device | `handoff.continueOn` (`desktop` / `same_device`), `handoff.employerOpenedAt` |
| Lineage | `application_events` (`package_requested` … `employer_application_opened`, `submitted`) |

Read it through `packageView(db, userId, packageId)` in `lib/quick-apply/service.ts`; do not read raw rows from another process without the owner check.

## Rules M20 must keep
- Opening the employer page is not submission. Submission is recorded only after owner confirmation (`markSubmitted`).
- Never answer legal, immigration, work-authorization or self-identification questions without an explicit owner answer.
- No CAPTCHA bypass, no access to employer accounts without authorization.
- Use only the approved versions; if the package revision changes, approval is withdrawn and M20 must stop.

## Simplify
No public, documented Simplify developer API or deep-link format was found (only the consumer extension and help pages; one unverified third-party directory listing). M20 should start with a feasibility check with Simplify directly. Until then, the supported path is: owner opens the employer page from ProRez/Telegram, downloads the approved PDFs, and uses Simplify (or nothing) manually.

## Open items carried over
- Parallel letter lane (needs a subscription concurrency test).
- Targeted Telegram revision request (reuse M18 revision services).
- `login_url` same-device sign-in (owner decision).
- Gmail confirmation matching: `applications.id` and the event lineage are ready; no Gmail work done in M19.
