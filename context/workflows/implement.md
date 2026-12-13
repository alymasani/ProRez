# Workflow: implement a change

1. Read `STATE.md`, the module file and the source it points to. Check `git status` and `git worktree list`: other sessions (Codex) may have uncommitted work. Don't touch it.
2. Check `DECISIONS.md` for any decision your change touches. If the change would override one, ask the owner first.
3. Make the smallest change that does the job. Put new behaviour behind a flag or version selector that is off by default. Include prompt, composition and rubric versions in the cache keys.
4. Add or update tests next to the code (`lib/**/*.test.ts`) and DB tests in `tests/db/` when persistence changes.
5. Run the checks in `test.md`, at least for the touched area, plus tsc and lint on the changed files.
6. Commit only if the owner asked. Stage by explicit path and use one commit per independent change.
7. Update project memory (`handoff.md`).
