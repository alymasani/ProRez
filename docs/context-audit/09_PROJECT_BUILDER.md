# 09 — Autonomous Project Builder (M5)

## 1. Architecture & Lifecycle (`apps/web/lib/projects/`) `[V]`

```mermaid
flowchart LR
    Gap["Gap Analysis (gap.ts)"] --> Idea["Ideation (archetypes.ts / claude-code)"]
    Idea --> BP["Blueprint (immutable once approved)"]
    BP --> Queue["project_tasks (SKIP LOCKED, 10m lease, 30s heartbeat)"]
    Queue --> Agent["Claude Code CLI (file tools only, --permission-mode dontAsk, budget caps)"]
    Agent --> Sandbox["Docker Sandbox (--network none, non-root, read-only rootfs, cap-drop ALL)"]
    Sandbox --> QA["Deterministic QA (qa.ts) + Independent Read-Only Review (review.ts)"]
    QA --> Approval["Web Publication Approval (typed owner/repoName, pinned verifiedCommit)"]
    Approval --> Publish["GitHub Publish (gh CLI, fail-closed if repo already exists)"]
    Publish --> Portfolio["recordPortfolio -> Experience(source='project_builder', unverified)"]
```

- **Worker Lane:** Runs inside `scripts/sync-worker.ts` (disable via `PROREZ_PROJECT_BUILDER_ENABLED=false`).
- **Cost Controls:** `project_ai_usage` ledger with `PROREZ_AI_DAILY_BUDGET_USD` ($5 default) and `PROREZ_AI_MONTHLY_BUDGET_USD` ($40 default).
- **Supported Runtimes:** `node:22-bookworm-slim`, `python:3.12-slim`, `golang:1.23-bookworm`, `rust:1-slim`.

---

## 2. Verified Execution History `[V][R]`

- **Discrepancy resolved (`docs/MILESTONE_5_PROGRESS.md`, `CONTEXT.md`):** All **4 of 4 milestones** of the Rivian–VW "Embedded Platforms" scanner project completed during M5 live acceptance (142/142 tests passing).
- **Why it was not published:** The independent read-only review ($0.64) flagged security defects in the generated scanner; execution stopped cleanly at the web publication approval checkpoint.
- **Published autonomous projects:** **0** `[R]`. **Entered M16 / generated résumé:** **0** `[V][R]`.

---

## 3. Isolation & Existing-Repository Protection `[V]`

- **Host & Network Isolation (`lib/projects/sandbox.ts`):** Generated code never executes on the host; fails closed if Docker is unavailable. Containers run with `--network none` (only approved `install` step uses `bridge`), `--cap-drop ALL`, `--security-opt no-new-privileges`, non-root `--user`, `--read-only` rootfs, memory/CPU/PID limits, stripped env, and only `/work` mounted.
- **Existing-Repository Protection (`lib/projects/publish.ts:138-144`):** Calls `github.repoExists(owner, repoName)`. If the repository already exists and `pub.repoUrl` was not created by ProRez, publication **fails closed** (*"already exists and was not created by ProRez"*). Uses `gh` CLI keyring OAuth (no tokens in remote URLs; `core.hooksPath=/dev/null`), re-runs `scanSecrets`, and defaults to `private` visibility.
- **Identity Separation:** M16 read-only GitHub client (`lib/github/credentials.ts`) refuses sharing `GITHUB_TOKEN`/`GH_TOKEN` used by M5 publishing `[V]`.

---

## 4. Evidence Attribution & M16 Exclusions `[V]`

- `recordPortfolio()` writes `Experience(source='project_builder')` and `SkillEvidence(verification='unverified', source='project_builder')` without altering `user_skills` proficiency.
- **Hard exclusions verified across the codebase:**
  - `lib/studio/master.ts:71,162`: hard-forces `verification='unverified'` and excludes from master résumé section pools.
  - `lib/ats/fit.ts:45`: skips `source === 'project_builder'`.
  - `lib/composition/evidence.ts:96`: marks ineligible (`"unreviewed Project Builder draft"`).
- **Remaining work for Phase 8:** Cross-job marginal-coverage project selection, repairing scanner security defects before any publication, and bounded M16 integration that preserves autonomous-implementation attribution separately from personally demonstrated mastery.
