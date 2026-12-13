# Application tracking

**Source (apps/web):** `lib/applications/` (`service.ts`, `transitions.ts`, `rows.ts`), `app/applications/`.

**Rules:**
- `markSubmitted` is the only way to record a submission, and only after the owner confirms it.
- Opening, filling or attaching never marks an application submitted.
- Preparation events (M19 and M20 event types) are kept separate from the submission.

**Status:** `[V]` live. `[P]` M21 Gmail correlation will use `applications.id` and the event lineage; not started.

**Docs:** `docs/context-audit/06_JOB_DISCOVERY_AND_APPLICATIONS.md` (`[R]`).
