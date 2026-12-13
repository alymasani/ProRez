# Workflow: tests

Run everything from `apps/web`. DB suites run one at a time against local PostgreSQL on 5433 (`TEST_DATABASE_URL` / `E2E_DATABASE_URL`), and their database names must end in `_test` or `_e2e`. No test calls a live model; providers are mocked or scripted.

| Suite | Command | Last full result |
|---|---|---|
| Types | `node node_modules/typescript/bin/tsc --noEmit` | see `STATE.md` |
| Lint | `npm run lint` | see `STATE.md` |
| Unit | `npm test` | see `STATE.md` |
| DB | `npm run test:db` | see `STATE.md` |
| Fixture e2e | `npm run test:e2e` | see `STATE.md` |
| DB e2e (Studio, letters, Quick Apply, Telegram) | `npm run test:e2e:db` | see `STATE.md` |
| Render | `npm run test:e2e:render` | see `STATE.md` |
| Extension | `npm run test:e2e:extension` | see `STATE.md` |
| Build | `npm run build` (in a worktree with a junctioned `node_modules`: `next build --webpack`) | see `STATE.md` |

**Known problems that predate the current work:**
- `lib/profile/m16i.test.ts` times out (5 s) under full-suite load and passes alone. Report it as a failure.
- `lib/profile/migration.test.ts` fails in CRLF checkouts, such as fresh worktrees.
- `persistence.spec.ts` focus check and board reliability: intermittent under load.

Never call a suite clean because a single failing test passed on rerun. Report the full-suite numbers and the rerun separately.

**Isolated servers:** set `PROREZ_NEXT_DIST_DIR=.next-xxx`; they use `tsconfig.isolated.json`. Don't stop the owner's dev server on port 3000.
