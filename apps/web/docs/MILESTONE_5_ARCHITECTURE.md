# Milestone 5: AI Portfolio Project Builder (architecture)

Turns a real ProRez job into an analysed skill gap, ranked project proposals, an approved and versioned blueprint, a locally executed and tested implementation, a quality review, and a user-approved GitHub repository, with Telegram updates. Single owner, desktop-hosted, no new paid infrastructure.

## Baseline reused (verified 2026-11-24)

| Need | Existing piece |
|---|---|
| Job requirements | `lib/recommend/engine.ts` `analyzeRequirements` / `rankJob` (catalogue-based, untrusted text treated as data, no model calls) |
| Skills and evidence | `user_skills`, `skill_evidence`, `experiences`, `recommendationProfile()` |
| Job description version | `job_postings.version` plus the SHA-256 recommendation `jobHash`; `job_description_snapshots` |
| Ownership | `app_users` (owner `…0001`), `requireMutationAccess()` / `requireOwner()` |
| Durable work | PostgreSQL leases (`FOR UPDATE SKIP LOCKED`), the desktop worker (`scripts/sync-worker.ts`) |
| Notifications | `notification_outbox` + `enqueueNotification` (dedupe keys); the `project_*` types already exist |
| Portfolio and evidence | `experiences` (`source=project_builder`, `sourceRef=project-build:<id>`) + `skill_evidence` (unverified, AI-assisted) |

Not present before M5: any LLM/AI provider integration, any GitHub integration, any project execution. The legacy `projects` table holds demo placeholders only and is left untouched.

## Components

```
Web (Next.js, owner session)                    Desktop worker (scripts/sync-worker.ts)
  /projects/builder        dashboard               project lane (lib/projects/runner.ts)
  /projects/builder/[id]   workspace UI              claims project_tasks (lease + heartbeat)
  /jobs/[id]  "Build project for this job"           planning tasks  -> PlanningProvider
  Server Actions (lib/projects/actions)              execute tasks   -> per-milestone loop
     5A analysis (deterministic, inline)                 CodingAgent (host, file tools only)
     5B/5C planning: local inline / AI -> queued         Sandbox (Docker, no network) build/test
     approvals, controls, publication approval        publish tasks   -> GitHub (gh CLI, user auth)
                    \                                  telegram       -> notification_outbox
                     +------------- Supabase PostgreSQL (authoritative) -------------+
```

## Providers (`lib/projects/providers/`)

- **PlanningProvider** (`ideate`, `blueprint`, `review`):
  - `local`: deterministic planner over a curated archetype library (`archetypes.ts`). Free, instant, offline. Labelled `local-planner` in provenance.
  - `claude-code`: Claude Code headless mode (`claude -p --tools "" --json-schema …`), using the owner's own Claude Code login. Output is validated with zod and rejected, never silently replaced, when invalid.
  - Selection: `PROREZ_PLANNER_PROVIDER=local|claude-code` (default `local`). Passive page loads never call a provider.
- **CodingAgent** (`run(task, workspace)`):
  - `claude-code`: documented headless invocation. The agent gets file tools only (`Read,Write,Edit,Glob,Grep`), an allowlist scoped to `./**`, `--permission-mode dontAsk` (anything else is denied), `--setting-sources ""`, `--strict-mcp-config`, `--no-session-persistence`, `--max-budget-usd`, a wall-clock timeout with process-group kill, and a **stripped environment** (`HOME`, `PATH`, `USER` only). Verified empirically 2026-11-24: a read of a canary file outside the workspace was denied, a write inside succeeded, and no shell tool existed.
  - `fixture`: deterministic, for tests only. It refuses to run unless the database is a `_test`/`_e2e` database, so production can never silently use it.
  - Codex: not installed on this desktop, so no adapter is shipped (reported, not faked).

## Isolation model (security)

1. **Authoring (agent):** host process with no shell and no network tools, filesystem confined to `PROREZ_WORKSPACE_ROOT/<build>/<execution>` by Claude Code's permission engine, and none of ProRez's environment variables. Workspaces live outside the ProRez repository and outside `~/.prorez`.
2. **Execution of generated code:** always inside Docker via `lib/projects/sandbox.ts`:
   - `--network none` for build, test and lint steps; dependency install runs only when the approved blueprint grants `network: registry`, as a separate step;
   - `--cap-drop ALL`, `--security-opt no-new-privileges`, non-root `--user`, `--read-only` root filesystem with a tmpfs `/tmp`;
   - `--memory`, `--cpus`, `--pids-limit` and a wall-clock timeout (`docker kill` on expiry);
   - only the workspace mounted at `/work`.

   If Docker is unavailable the executor **fails closed**; it never runs generated code on the host.
3. **Secrets:** sandbox containers get an empty environment. Before publication, `qa.ts` scans the workspace for credential patterns **and for the literal values of ProRez's own secrets** (database URLs, Supabase keys, Telegram token, AI keys).
4. **Guardrails:** one active execution at a time (partial unique index), bounded attempts per milestone (`PROREZ_PROJECT_MAX_REPAIRS`, default 2), per-agent-call budget and timeout, workspace size cap, and a daily/monthly AI budget ledger.

## Lifecycle (`lib/projects/state.ts`)

Build: `draft → analyzed → proposals_ready → proposal_selected → blueprint_ready → awaiting_approval → approved → queued → preparing_workspace → implementing ⇄ testing ⇄ repairing → awaiting_review → completed`, with `failed` / `cancelled` from any active state, and `failed`/`cancelled → queued` on retry. Transitions are validated in code and guarded by compare-and-swap updates.

Executions carry their own durable state (`queued, running, paused, cancelling, succeeded, failed, cancelled`), the lease owner and expiry, a heartbeat, the current milestone, a per-milestone attempt count, the last workspace commit, usage, and an event log.

### Approval points

| Action | Who and how |
|---|---|
| Select a proposal | Owner, web |
| Approve the blueprint (creates an immutable version; a DB trigger blocks edits) | Owner, web; records scope, technologies, external services, network permission and repository destination |
| Queue the build | Owner, web; requires an approved blueprint |
| Publish to GitHub (owner, repo name, visibility default **private**) | Owner, web; separate approval tied to the reviewed commit |
| Telegram | Links and status only; no approve or execute actions from Telegram |

## Per-milestone execution

For each blueprint milestone, in dependency order:
1. Build a bounded task: the milestone objective, deliverables, acceptance criteria, the files so far, and the failures of the previous attempt.
2. Run the agent in the workspace.
3. Snapshot the changed files with git, committed in the workspace repository.
4. Run the planned commands in the sandbox and parse the results.
5. On failure, repair with the diagnostics, up to the configured attempts.
6. Mark the milestone verified only when its commands pass.

Exit code 0 from the agent is never evidence. After the last milestone: full QA (5E), then `awaiting_review`.

**Restart recovery:** a claim takes a lease (default 10 min, heartbeat every 30 s). A worker that finds an expired lease resets the workspace to the last verified milestone commit and resumes there. Cancellation sets `cancel_requested_at`; the runner polls it, kills the agent's process group or the container, and records `cancelled`. Pause takes effect at the next milestone boundary.

## Quality (5E)

Deterministic facts first:
- build, lint, typecheck and test exit codes, with parsers for vitest/jest, pytest, go test, cargo and node:test summaries;
- a requirement → milestone → command trace;
- a secret scan;
- unsafe-pattern scan (shell `exec` with interpolation, `eval`, `shell=True`, path joins of request data);
- workspace hygiene (README, tests present, CI file).

The gate outcome is one of `passed | passed_with_warnings | needs_repair | failed | awaiting_human_review`. A failing test can never produce `passed*`. The optional LLM review (claude-code with read-only tools) adds a design commentary but cannot change deterministic facts.

## GitHub (5F)

The `gh` CLI with the owner's existing OAuth login (documented auth, keyring-stored, never embedded in remote URLs). Before publication the system verifies:
- the destination owner is the authenticated login or an org the login administers;
- whether the repository already exists (an unrecorded existing repository is refused; a recorded one resumes);
- the secret scan passes.

`gh repo create <owner>/<name> --private --source <workspace> --push`. Publication is idempotent: a unique row per build records the repository and pushed commit.

## Cost controls

Every AI call is recorded (`project_ai_usage`: provider, model, purpose, tokens, estimated cost). Checks run before each call: `PROREZ_AI_DAILY_BUDGET_USD` (default 5), `PROREZ_AI_MONTHLY_BUDGET_USD` (default 40), per-call caps (`--max-budget-usd`). Gap analyses are cached by (job hash, profile version, analysis version); proposals and blueprints are generated only by explicit actions. Tests use the fixture agent and the local planner only.

## Validation strategy

- Unit tests: gap classification, novelty, rubric, blueprint graph and traceability, state machine, CLI argument and environment construction, output parsers, secret scan, gh adapter (mocked process runner).
- DB tests: the full 23-step flow with the fixture agent and **real Docker builds and tests** (skipped with a reason when Docker is absent), plus leases, recovery, cancellation, owner isolation, immutability and publication idempotency.
- Browser test: the builder workflow.
- One bounded live acceptance run with the claude-code agent.
