# Workflow: read-only audit

- Change nothing: no writes, migrations or model calls. Production database access is read-only, and only if the owner allowed it.
- Label every claim (`[V]`, `[I]`, `[R]`, `[H]`) and give its source (file and line, test, commit or command output).
- Keep existing problems separate from regressions: compare against a base commit, using a worktree when needed.
- Write the report under `apps/web/docs/<area>/`. Add a single line to `STATE.md` or the module file that points to it.
