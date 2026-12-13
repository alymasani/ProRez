# Workflow: update project memory (handoff)

At the end of a meaningful piece of work:

1. **`STATE.md`:** update the table rows you changed. Each row gives a status label and a reference (commit, test, doc). Replace outdated lines rather than appending. Keep the file under about 6 KB.
2. **`milestones/ACTIVE.md`:** tick the acceptance criteria you met, and update the next task, blockers and pending owner approvals.
3. **`DECISIONS.md`:** add a line only for a new owner decision, with its date and record.
4. **Module file:** update its status line when the module's state changed.
5. Write detailed results in `apps/web/docs/...` and link to them. Don't copy them into `context/`.
6. Latest test results: put a single row per suite in `STATE.md`, with the date and commit.

A fresh agent should be able to continue from: "Continue the active milestone. Read the project navigation instructions and relevant module context. Verify existing state, implement the next task, run tests and update project memory."
