# Milestone 5 progress (resume point for interrupted sessions)

Architecture: [MILESTONE_5_ARCHITECTURE.md](MILESTONE_5_ARCHITECTURE.md). Code: `lib/projects/`, `app/projects/builder/`, migration `20261220000000_milestone5_project_builder`.

## Phase 0: audit and design (done)
- Baseline verified: no AI provider and no GitHub integration existed; requirement extraction, skills and evidence, the outbox and leases are reused.
- Claude Code CLI 2.1.330 (VS Code extension binary) supports documented headless mode. A permission probe (2026-11-24, $0.0013, model haiku) denied a read outside the workspace and allowed a write inside it, with no shell tool. Codex is not installed.
- `gh` is authenticated as `alymasani` (scopes: repo, workflow, read:org, gist). Docker 29.9 is available for the sandbox.
- Migration: 11 additive tables with RLS, CHECK constraints, an immutable-blueprint trigger, and partial unique indexes (one active execution per build, one open task per kind). Verified zero drift against `schema.prisma` on a scratch database.

## Gates 5A–5F, backend (done, 2026-11-24)
- Code: `lib/projects/` (gap, archetypes, ideation, schemas, providers/{planner,claude-cli}, agents, sandbox, workspace, runner, tasks, qa, publish, github, notify, service, state, usage, config). The worker lane is wired into `scripts/sync-worker.ts` (`PROREZ_PROJECT_BUILDER_ENABLED=false` disables it).
- Unit: 35 tests in `lib/projects/*.test.ts`.
- DB end-to-end (`tests/db/project-builder.db.test.ts`): 5 tests with **real Docker** builds and tests of generated files. They cover recovery after worker shutdown, a bounded repair, the quality gate, publication approval, idempotency and refusal cases, cancellation, fail-closed without Docker, and owner isolation.
- Sandbox isolation verified empirically: uid 501, no network, read-only root filesystem, CapEff 0, no host secrets, timeout kills the container.
- Defects found and fixed by the end-to-end test: a lockfile written by the install step made the workspace dirty, so it is now committed into the verified state and the workspace is reset after QA; the `notification_outbox` CHECK lacked `project_published`, so the migration now extends it.
- Next: UI (`/projects/builder`), job-page entry point, Telegram `/projects`, regression, then the live acceptance run.

## UI, production migration and worker (2026-11-24)
- UI: `/projects/builder` (dashboard) and `/projects/builder/[buildId]`. The builder page covers:
  - gap analysis and constraints;
  - proposal comparison;
  - blueprint view, editing and approval;
  - start, pause, resume, cancel and retry controls;
  - persisted log, test results and quality gate;
  - path-confined file inspection;
  - publication review with typed-name approval.

  The job page has a working "Build project for this job" button.
- Supabase: verified backup `~/ProRezBackups/supabase-pre-m5-2026-11-24/` (isolated restore matched), then `migrate deploy` of `20261220000000_milestone5_project_builder`; `harden` re-verified.
- The cloud worker was killed earlier by pooler connection drops and machine overload; it was restarted with the project lane.
- Build: `turbopackIgnore` hints in `workspace.ts` and `config.ts` remove the file-tracer warnings. A Playwright `webServer` timeout left a stale `.next/lock` that stalled later builds. Load average was about 16, from Safari and contactsd, which also stalled browser tests.
- Live acceptance: Rivianvw "Embedded Platforms" intern job (gap: Security engineering → dependency/secret scanner, Node), one milestone, claude-code agent.

## Final acceptance (2026-11-25)
See CONTEXT.md "Final acceptance" for the full numbers.
- The scanner project is 4/4 milestones with 142/142 tests (`continueBuild`, with crash recovery from sleep and a final-gate repair of credential-shaped fixtures). Fresh-clone install, build and tests verified independently.
- The AI planner and blueprint ran live and are much more job-specific than the templates. They lean on heavy infrastructure, and a multi-runtime blueprint was unbuildable; both are now caught (feasibility penalty, `sandboxCompatibility` approval block).
- The independent read-only review ran live ($0.64) and found real security defects in the generated scanner. They are not fixed; a targeted repair is recommended before publishing.
- Stopped at the publication approval checkpoint (private, commit `2fb8233`); not published.
- Tests: unit 480, DB 191 (Project Builder DB: 8 tests with real Docker).
