# ProRez: instructions for coding agents

These are the shared instructions for every coding agent (Claude, Codex, Neon and local models). Model-specific files such as `CLAUDE.md` only point here.

**ProRez** is a personal career platform for one owner. It finds Canadian entry-level software jobs, matches them to the owner's evidence, writes and critiques tailored résumés and cover letters, prepares application packages and tracks applications. The app is in `apps/web` (Next.js 16, React 19, Prisma 7, PostgreSQL, Vitest, Playwright). Read `apps/web/AGENTS.md` before writing Next.js code.

## Start every task here
1. Read `context/STATE.md`: what is live, what is pending and what is blocked.
2. To continue the milestone, read `context/milestones/ACTIVE.md`.
3. Use `context/INDEX.md` to find the one or two module files for your task (`context/modules/<area>.md`), then read the source they point to.
4. Follow the matching workflow in `context/workflows/` (`implement`, `audit`, `test`, `benchmark`, `handoff`).
5. For anything that writes, reviews or lays out a résumé or cover letter, follow `context/RESUME_AND_LETTER_RULES.md` (owner rules).
6. Open historical reports (`apps/web/docs/`, `context/archive/`) only when a module file sends you there.

Source code is the authority. If a context file disagrees with the code, trust the code and fix the context file.

## Safety rules (owner)
- Don't commit, push, merge to a remote, deploy or run production migrations unless the owner asks for that step.
- Don't reset, delete or overwrite data, branches or other sessions' uncommitted work. Stage files by explicit path; never `git add -A`.
- Never print, copy or commit secrets (`.env*`), private candidate evidence (`apps/web/docs/**/private/`, `benchmarks/*/inputs|results|anonymized|evaluations|structure/`) or raw form captures.
- Model calls cost the owner's subscription. Make no live model call that the task does not need. Use synthetic data for live AI tests, and say how many calls you made and how many tokens they used.
- Never submit an employer application, create employer accounts or bypass CAPTCHAs. Human approval stays mandatory for documents and submissions.
- Don't edit the root `README.md`. Don't stop processes you didn't start (the owner runs `web:cloud` and exactly one `worker:cloud`).
- Report truthfully: claim only the tests and live steps that actually ran, with counts, failures and skips.

## Status labels (use them in context files and reports)
`[V]` verified (test, run or source check, with a reference) · `[I]` implemented, not verified end to end · `[R]` reported in older docs, not re-checked · `[H]` hypothesis · `[P]` proposed · `[O]` owner decision · `[PEND]` waiting for human validation or approval · `[B]` blocked · `[D]` disabled, frozen or superseded.

## Commands (from `apps/web`)
- Run: `npm run web:cloud` and `npm run worker:cloud` (one worker; restart it after worker, studio or intelligence changes).
- Check: `npm run lint`, `node node_modules/typescript/bin/tsc --noEmit`, `npm test`, `npm run test:db`, `npm run test:e2e` (also `:db`, `:render`, `:extension`), `npm run build`. Details: `context/workflows/test.md`.

## After meaningful work
Update `context/STATE.md` and, when relevant, `context/milestones/ACTIVE.md` and `context/DECISIONS.md`, following `context/workflows/handoff.md`. Keep those files short. Put detailed reports in `apps/web/docs/` and link to them.

## Working style
Be concise. Lead with the result. Subagents do the one task they were given, return the result and stop.
