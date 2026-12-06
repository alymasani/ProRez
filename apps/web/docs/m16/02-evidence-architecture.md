# M16B: Unified Master Profile and evidence architecture (M16C schema implemented; DB execution BLOCKED)

Status: **Schema, projection, fact-guard and M15 integration IMPLEMENTED (unit-verified); migration NOT yet executed against PostgreSQL (BLOCKED, see DB_TEST_SETUP.md). Where this document differs from the shipped migration, the migration and the "As built" section below win.** Labels: IMPLEMENTED / VERIFIED / HYPOTHESIS / PENDING HUMAN ACCEPTANCE / BLOCKED.

## 1. Principles

1. **Extend, don't replace.** `experiences`, `resume_accomplishments`, `user_skills`, `skill_evidence`, `master_resumes` stay and keep working. New tables are additive and reference them.
2. **One read seam.** `loadEvidence()` remains how résumé intelligence reads the candidate. A new profile layer feeds it; consumers (M14B pack, M15 units, fact guard) are not rewritten.
3. **Three separate axes, never merged:** *extraction confidence* (how sure the extractor is), *verification* (did a human/deterministic check accept the claim), *ownership* (who did the work). A confident model does not verify anything.
4. **Provenance is immutable, interpretations are not.** Sources are append-only and content-hashed. Claims point at sources.
5. **Absence of evidence is not evidence of absence.** "No evidence collected" is a distinct state from "does not have the skill".

## 2. Logical model

| Logical entity (brief) | Physical home | New or reused |
|---|---|---|
| Candidate profile: personal info, education, certifications, awards, professional history | `master_resumes` (+ `languages` JSONB column), `experiences` kinds `education/certification/employment`, `awards` JSON | reused; one additive column |
| Experiences and projects (all kinds, status, team context, responsibilities, many repositories) | `experiences` (+ nullable `status`, `team_context`, `responsibilities text[]`) and `repositories.experience_id` | reused + 3 nullable columns |
| Contributions | `contributions` | **new** |
| Evidence units (atomic traceable claims) | `evidence_claims` | **new** |
| Metrics | `evidence_metrics` | **new** |
| Sources and provenance | `evidence_sources`, `claim_sources` | **new** |
| Technologies (what was used) | existing `skills` + `skill_evidence`; per-contribution attribution in `contribution_skills` | reused + 1 join table |
| Competencies (what capability was demonstrated) | `competencies` (global catalogue) + `contribution_competencies` | **new** |
| Repositories and sync | `repositories`, `repository_snapshots`, `repository_subsystems`, `repository_sync_jobs` | **new** |
| History / audit | `evidence_events` (append-only) | **new** |

Eleven new tables. The brief says the logical entities are requirements, not a table each: `competencies` and `contribution_*` joins are kept separate only because they need foreign-key integrity; claim `structured` details and contribution `detail` are validated JSON rather than dozens of columns.

## 3. Entity relationship diagram

```mermaid
erDiagram
  app_users ||--o{ experiences : owns
  app_users ||--o{ repositories : connects
  experiences ||--o{ resume_accomplishments : "legacy bullets"
  experiences ||--o{ repositories : "linked (many)"
  experiences ||--o{ contributions : has
  resume_accomplishments |o--o| contributions : "legacy_accomplishment_id (unique, nullable)"
  repositories ||--o{ repository_snapshots : "per analyzed commit"
  repositories ||--o{ repository_subsystems : contains
  repositories ||--o{ repository_sync_jobs : "queue + log"
  repositories ||--o{ evidence_sources : "commits/files/PRs"
  repository_subsystems |o--o{ contributions : "derived from"
  contributions ||--|{ evidence_claims : "atomic claims"
  contributions ||--o{ contribution_skills : "technologies used"
  contributions ||--o{ contribution_competencies : demonstrates
  skills ||--o{ contribution_skills : ""
  competencies ||--o{ contribution_competencies : ""
  evidence_claims ||--o{ evidence_metrics : "measured results"
  evidence_claims ||--o{ claim_sources : "supported by"
  evidence_sources ||--o{ claim_sources : ""
  evidence_claims ||--o{ evidence_events : history
  contributions ||--o{ evidence_events : history
```

Every new table has `user_id` and uses the existing tenant-safe pattern: child rows reference the parent with a composite FK `(parent_id, user_id)` against a `UNIQUE (id, user_id)` on the parent (as `experiences_id_owner_key` does), so a row can never point at another user's parent.

## 4. Table definitions (proposed columns; final DDL is M16C)

**`contributions`**: one distinct engineering accomplishment.
`id uuid`, `user_id`, `experience_id` (composite FK), `repository_id?`, `subsystem_id?`, `legacy_accomplishment_id? UNIQUE`, `title`, `detail jsonb` (zod-validated optional fields: `problem, action, implementation, mechanism, decisions[], outcome, validation, limitations[]`), `implementation_status` (`implemented|tested|experimental|planned|abandoned|unknown`), `ownership` (see section 6), `disclosure` (`public|confidential|redacted`), `state` (see section 7), `origin` (`owner_entered|owner_imported|github_deterministic|ai_extracted`), `canonical_text` (the owner-approved sentence, if any), `version int`, timestamps. No field is required beyond `title`, `origin`, `state`.

**`evidence_claims`**: the individually traceable unit. `id`, `user_id`, `contribution_id` (composite FK), `claim_type` (`action|mechanism|technology|outcome|validation|ownership|status|context`), `statement` (canonical factual sentence), `structured jsonb` (typed components, e.g. `{technology, role}`), `verification` (`extracted|needs_review|approved|rejected|superseded|stale`), `verified_by` (`owner|owner_legacy|deterministic|null`), `ownership_scope` (section 6), `extraction_confidence real?` (never used for eligibility), `limitations text[]`, `supersedes_id?`, `statement_hash`, timestamps. Unique `(contribution_id, statement_hash)` makes extraction idempotent.

**`evidence_metrics`**: stored independently of any bullet's wording.
`claim_id`, `name`, `unit`, `baseline_low/baseline_high/result_low/result_high numeric?`, `qualifier` (`exact|approx|at_least|at_most|range`), `original_text` (verbatim, e.g. "~2-3 GB to 600 MB"), `context`, `methodology?`, `derived jsonb?` (a computed percentage is stored here, flagged derived, and never replaces the original), `attribution` (`personal|team|unknown`). A range keeps `baseline_low=2, baseline_high=3, qualifier=approx`; no precise percentage is produced unless the owner approves the derived value.

**`evidence_sources`**: append-only provenance.
`id`, `user_id`, `kind` (`resume|owner_statement|repo|commit|pull_request|file|doc|test_result|benchmark|upload`), `repository_id?`, `commit_sha?` (40 hex, immutable), `path?`, `line_start/line_end?`, `symbol?`, `content_hash`, `locator jsonb`, `trust` (`owner_entered|owner_confirmed|deterministic|ai_extracted`), `captured_at`. Unique `(user_id, kind, repository_id, commit_sha, path, content_hash)`. A repository source must carry a commit SHA, never only a branch name.

**`claim_sources`**: `(claim_id, source_id, role)` with role `supports|contradicts|context`; PK on all three.

**`repositories`**: `id`, `user_id`, `provider='github'`, `github_repo_id bigint` (rename-proof), `owner`, `name`, `visibility`, `is_fork`, `is_archived`, `default_branch`, `selected_branch`, `experience_id?` (composite FK, many repos to one experience), `status` (`linked|paused|excluded|disconnected|error`), `health` (`ok|auth_failed|rate_limited|not_found|access_revoked`), `ai_consent jsonb` (`{providers:[], grantedAt, scope}`; empty = deterministic analysis only), `exclude_globs text[]`, `last_synced_sha?`, `last_synced_at?`, budgets (`max_calls`, `max_cost_usd`). Unique `(user_id, github_repo_id)`. The user picks repositories; nothing is auto-discovered into analysis.

**`repository_snapshots`**: `(repository_id, commit_sha)` unique; `tree_hash`, `inventory jsonb` (paths, sizes, hashes, language; bounded), `manifests jsonb` (dependency/build/CI/test detection), `pipeline_version`, `analyzed_at`. Deterministic output, reusable by hash.

**`repository_subsystems`**: `id`, `repository_id`, `name`, `paths text[]`, `content_hash` (hash of member file hashes), `deterministic jsonb`, `analysis jsonb?`, `analysis_key` (model + prompt version + content_hash), `state` (`current|stale|removed`), `first_seen_sha`, `last_seen_sha`. Incremental reanalysis is "recompute `content_hash`; if unchanged keep `analysis`".

**`repository_sync_jobs`**: queue and log, with `lease_owner`, `lease_expires_at`, `attempts`, `kind` (`index|analyze|sync`), `status`, `from_sha`, `to_sha`, `idempotency_key UNIQUE (repository_id, kind, to_sha, pipeline_version)`, `usage jsonb` (calls, tokens, latency, estimated cost), `error`, `cancel_requested`. Same lease pattern as `workflow_runs`/`project_executions`.

**`competencies`** (global, seeded): `id` slug, `name`, `category`, `parent_id`, `description`. **`contribution_competencies`**: `(contribution_id, competency_id, level)` with level `direct|transferable|exposure|inferred`, plus `claim_id?` pointing at the supporting claim. **`contribution_skills`**: `(contribution_id, skill_id, role?, level)` (`role` e.g. "language", "framework", "hardware"). A technology appearing in a repository creates **no** `contribution_skills` row on its own; only an approved claim does.

**`evidence_events`**: append-only `(entity_type, entity_id, action, from_state, to_state, actor ('owner'|'system'|'ai'), diff jsonb, at)`. Satisfies "creation and modification history".

**Additive columns on existing tables:** `experiences.status text?`, `experiences.team_context text?`, `experiences.responsibilities text[]`, `master_resumes.languages jsonb`, `app_users.profile_version int default 1` (bumped by every new-model write; `skills_version` keeps its current meaning).

## 5. Why contribution, claim and metric are separate

A contribution is what a résumé bullet is *about* ("replaced polling with an event-driven scheduler"). A claim is one checkable sentence in it ("uses FreeRTOS queues", "tested on hardware", "owner wrote the scheduler"). The owner can approve the action claim and reject the metric claim. Metrics are separate rows because they are the first thing M15 loses (blind-review concern) and must survive rewording. Legacy bullets map 1:1 to a contribution with one `action` claim; nothing is lost and nothing is invented.

## 6. Ownership and verification model

Ownership scope (`contributions.ownership`, `evidence_claims.ownership_scope`), ordered by strength of personal attribution:

| Value | Meaning | Résumé eligibility (default policy) |
|---|---|---|
| `owner_confirmed` | Owner states they were responsible (explicit confirmation) | eligible as "I" |
| `authored` | Deterministic evidence: owner's linked identity authored the relevant diffs/PRs | eligible after approval |
| `reviewed_maintained` | Reviewed or maintained, not authored | eligible only with matching verb ("reviewed", "maintained"); **decision D5** |
| `team` | Team-level accomplishment | eligible only worded as team work |
| `repo_capability` | The repository can do this; authorship unknown | **never** eligible as a personal claim |
| `unverified_inferred` | Model inference | never eligible |

Evidence for `authored`: commit author metadata mapped to the owner's declared identities, PR authorship, diffs touching the subsystem, review activity. Commit counts and `git blame` are **signals, never proof** (squash, rebase, shared accounts, pair work). Only `owner_confirmed` or deterministic `authored` plus owner approval is eligible without qualification.

Verification state machine (`evidence_claims.verification`): `extracted -> needs_review -> approved | rejected`; `approved -> superseded` (owner edit or newer approved claim) or `-> stale` (the source later changed or was removed; history kept); `rejected` is sticky. A later AI extraction can never overwrite an `approved` or `rejected` claim; it can only create a new `needs_review` claim linked by `supersedes_id`, which surfaces as a *conflict* for the owner. Legacy mapping at the adapter boundary: `approved -> "verified"`, `needs_review -> "needs_verification"`, everything else is excluded (as `unverified` is today).

**Résumé eligibility** (single predicate, one place in code): `verification='approved' AND ownership IN (policy-allowed) AND disclosure='public' AND implementation_status IN ('implemented','tested') AND state not stale/rejected`. Planned/abandoned/experimental work is retrievable only with status-appropriate wording and never as shipped functionality. A test file is not proof tests passed; a benchmark script is not proof of an improvement; no model may supply a number: metrics enter only from owner statements, recorded benchmark artifacts the owner approves, or deterministic extraction of existing text.

## 7. Data lifecycle

```
GitHub (read-only, pinned commit SHA)
  -> repository_snapshots (deterministic inventory + manifests)         [no AI]
  -> repository_subsystems (grouped paths + content_hash)               [no AI]
  -> AI proposal per changed subsystem (schema-validated, budgeted)     [consent-gated]
  -> contributions + evidence_claims (verification=needs_review, origin=ai_extracted)
  -> owner review (approve / correct / set ownership / mark team / confidential / reject)
  -> approved claims -> loadEvidence projection -> M14B/M15 retrieval + fact guard
  -> new repo commits -> content_hash differs -> only affected subsystems re-proposed
  -> removed code -> claims become stale (kept, dated), never deleted
```
Approved résumé versions stay immutable; they keep their `evidenceHash` and resolvable ids.

## 8. Indexing strategy

- Tenant first on every list path: `(user_id, ...)` leading column.
- `contributions (user_id, experience_id, state)`; partial unique `legacy_accomplishment_id WHERE NOT NULL`.
- `evidence_claims (contribution_id, verification)`; partial index `WHERE verification IN ('needs_review')` for the review queue; unique `(contribution_id, statement_hash)`.
- `evidence_sources` unique key above; `(repository_id, commit_sha)`.
- `repositories (user_id, status)`; unique `(user_id, github_repo_id)`.
- `repository_sync_jobs`: partial index `(status, created_at) WHERE status IN ('queued','running')` for claiming (same shape as `workflow_runs_task_queue_idx`); unique idempotency key.
- `repository_subsystems (repository_id, state)`, `(repository_id, content_hash)`.
- `evidence_events (entity_type, entity_id, at)`.
- No full-text/vector index in M16; retrieval is bounded in code (section 9) and scored lexically/taxonomically like M15. Embeddings are out of scope until measured need (HYPOTHESIS that lexical + taxonomy retrieval suffices).

## 9. Compatibility with the existing system

1. **Projection into `Evidence`.** A new module (`lib/profile/`, name provisional) builds approved contributions into the existing `EvidenceExperience.accomplishments[]` shape (synthetic accomplishment entries: `id` = contribution id, `text` = `canonical_text`, plus optional `structured`). This is what lets the fact guard (`accomplishmentIndex`), M14B `evidencePack` and M15 `evidenceUnits` consume new evidence **with no change to their contracts**. M15 `EvidenceUnit.structured` and `limitations` are filled from the claim/metric/limitation rows (the hooks already exist).
2. **Stable ids.** Legacy accomplishments keep their ids as `EvidenceUnit.id`; stored résumé `sourceIds` and bank cache keys stay valid. New contributions get new uuids.
3. **Hash stability.** `Evidence.hash` is unchanged for a user with no structured evidence. When structured evidence exists, a `profileVersion` component is added to the hashed object. Result: no cache invalidation for existing data; correct invalidation when the profile changes.
4. **Flag.** A new `PROREZ_INTEL_EVIDENCE` = `legacy` (default) | `structured`, orthogonal to `PROREZ_INTEL_COMPOSER` (`m14`/`m15`/`m15-master` keep their meaning). Production behaviour is unchanged until the owner flips it after acceptance.
5. **No two-way sync.** Legacy text-origin bullets remain authoritative in `resume_accomplishments` and are edited in the current UI; the adapter *unions* legacy and structured contributions. New-origin contributions have no legacy row. This avoids conflicting edits. Writers in `master.ts`/`skills/service.ts`/`publish.ts` additionally maintain the 1:1 legacy contribution row in the same transaction (idempotent upsert on `legacy_accomplishment_id`).
6. **Other consumers untouched:** recommendations (`user_skills`, `user_confirmed` evidence) and gap analysis keep reading existing tables; they gain structured competencies only in a later milestone.
7. **Retrieval for M16I:** `retrieveStructured(job interpretation, ats context)` returns at most N (default 40/60 like `composition/evidence.ts:224`) `EvidenceUnit`s ranked by relevance, ownership, depth, metric presence and complementarity, with redundancy suppression, excluding rejected/confidential/unsupported. M15's scoring constants are not changed.

## 10. Decisions needed from the owner before M16C/M16D

| # | Decision | Recommendation |
|---|---|---|
| D1 | **GitHub read credential.** (a) reuse the desktop `gh` login, (b) dedicated fine-grained read-only token in `.env.worker.local`, (c) GitHub App/OAuth | (b). `gh` here has publish scope for M5 (violates least privilege); (c) needs a hosted callback and a new service. Plain `fetch` to the REST API; no new dependency. |
| D2 | **Private-repo AI authorization.** Default: private repository content is analysed deterministically only; AI analysis needs per-repository consent naming the provider(s) (Codex/OpenAI, Claude CLI, Gemini). | Gemini excluded for private repos by default (free tier may be human-reviewed); public repos still need the owner to select them. |
| D3 | **Docs location.** The brief says `docs/m16/`; the repo keeps docs in `apps/web/docs/`. | Used `apps/web/docs/m16/`. Say if you want a repo-root `docs/`. |
| D4 | **Local PostgreSQL for M16C tests.** Docker is not installed here; migration, RLS, idempotency and interrupted-migration tests need it. | Install Docker Desktop (`npm run db:up`) or a native PostgreSQL 17 and point `TEST_DATABASE_URL`/`E2E_DATABASE_URL` at `*_test`/`*_e2e` databases. Without it M16C cannot be accepted. **BLOCKED** until then. |
| D5 | **Is `reviewed_maintained` résumé-eligible?** | Eligible only with a matching verb ("reviewed", "maintained"); never as "built". |
| D6 | **Owner identity mapping** for attribution: which git author names/emails and GitHub logins are yours. | Owner enters them once in the Master Profile; stored in a small `owner_identities` list on `repositories`/profile (design in M16G). |

## 11. Architectural decision records

- **ADR-1 Additive extension.** Keep legacy tables authoritative for legacy text; add tables around them. Rejected: replacing `resume_accomplishments` (breaks stored `sourceIds`, 15 `loadEvidence` call sites, guard, caches).
- **ADR-2 Contribution/claim/metric split.** Rejected: one wide `evidence` table (cannot approve parts independently, repeats the text-only problem).
- **ADR-3 Three independent axes** (confidence, verification, ownership). Rejected: a single "verified" flag (the existing three vocabularies already show the confusion).
- **ADR-4 Hash stability** (section 9.3). Rejected: always including new fields (mass cache invalidation, new AI spend).
- **ADR-5 Reconcile-on-demand, no two-way sync (revised from write-through).** Legacy rows stay authoritative for wording and trust; `lib/profile/backfill.ts` creates one contribution + one action claim per legacy bullet idempotently, so no existing write path (`master.ts`, `skills/service.ts`, `projects/publish.ts`) is modified.
- **ADR-6 Own sync queue table.** `workflow_runs` needs an application and has a six-value `task` CHECK; reuse would force fake applications. Follow the `project_executions`/`workflow_runs` lease pattern in the existing worker process as a new lane; no new service.
- **ADR-7 REST via `fetch`, read-only pinned-SHA access, polling.** No webhook receiver (would need a public always-on endpoint). Scheduled polling plus manual sync from the existing worker.
- **ADR-8 Competencies are not skills.** Separate global catalogue; technology presence never implies proficiency.
- **ADR-9 Subsystem-level analysis cache** keyed by content hash (not whole-repo prompts).
- **ADR-10 Secrets and untrusted text.** Never log or prompt credentials; files matching secret patterns are excluded before hashing (reuse `lib/projects/qa.ts` rules); repository text is placed in data fields of prompts and cannot alter tool privileges (analysis agents get no tools).
- **ADR-11 RLS posture.** Copy existing: `ENABLE ROW LEVEL SECURITY`, revoke `anon`/`authenticated`, no policies; isolation by `user_id` predicates and composite FKs; **tested** with cross-user queries in M16C.

## 12. Migration and rollback outline (for M16C)

One migration, `milestone16_master_profile`, creating only new tables, nullable columns, indexes and RLS; no data rewritten. Backfill is a separate idempotent script (`legacy_accomplishment_id` unique makes re-runs no-ops) that creates one contribution + one `action` claim per existing accomplishment with `origin='owner_imported'`, `verified_by='owner_legacy'` (explicitly *not* independently verified), `ownership='unverified_inferred'` until the owner confirms, and no invented metrics. Rollback: stop reading (flag `legacy`), then drop new tables in reverse dependency order and the four added columns; legacy data was never modified. Remote application needs `PROREZ_ALLOW_REMOTE_MIGRATIONS=true` and owner approval; development uses `_test` databases only.

## 13. Risks and open assumptions

- HYPOTHESIS: the server's DB role bypasses RLS (needed for the current app); verify in M16C with a cross-user test.
- HYPOTHESIS: lexical + taxonomy retrieval over a few hundred structured units is enough; measure in M16J against the legacy path.
- Risk: owner review burden. Mitigation (M16H): group by subsystem, surface only contribution-level items, never dependency-level observations.
- Risk: attribution is intrinsically uncertain; policy errs toward excluding.

## 14. As built (M16C) and table justification

Differences from the proposal above: **13 tables** (not eleven): the two additions are the join tables `contribution_skills` and `contribution_competencies`, which section 2 already said would be kept separate for foreign-key integrity (a JSON array of skill ids on `contributions` cannot be FK-checked and would let a contribution reference another user's skill); no other table was added, and M16E added only columns (snapshot `branch/status/limitations/stats/index`, job `trigger/branch/run_after/progress`, repository `sync_interval_minutes/last_attempt_at/subsystem_map`); no `app_users.profile_version` (the semantic hash covers invalidation); `contributions.involvement` (led, implemented, designed, integrated, tested, audited, reviewed, maintained, collaborated, unknown) controls allowed leading verbs, independent of `ownership`; `contributions.enriched` marks owner-enriched legacy links (un-enriched links are ignored, so no hash change and no re-approval); `master_resumes.identities` JSON holds alias candidates/decisions; rollback script `rollback-m16.sql` (unexecuted).

| Table | Why it cannot reuse existing infrastructure |
|---|---|
| repositories | GitHub identity, connection, health and the three authorisations; nothing similar exists |
| repository_snapshots | pinned-SHA analysis results, immutable history |
| repository_subsystems | unit of analysis/caching (ADR-9) |
| repository_sync_jobs | `workflow_runs` requires an application and a fixed task CHECK (ADR-6) |
| evidence_sources | commit/file/PR provenance, append-only |
| contributions | one accomplishment with ownership/involvement/status/disclosure; legacy bullets are text-only |
| evidence_claims | independently approvable facts; verifier required by CHECK |
| evidence_metrics | ranges/qualifiers must not collapse into numbers in text |
| claim_sources | many-to-many claim to source, supports/contradicts |
| contribution_skills | links to the existing `skills` table with role |
| competencies, contribution_competencies | global catalogue distinct from skills (ADR-8) |
| evidence_events | append-only audit trail of approvals/rejections |

## 15. M16F/G additions (as built)
Tables are now **14**: `repository_analyses` caches validated semantic results keyed by content, versions and model; it is separate from `repository_snapshots` (deterministic) so an index is never mistaken for an analysis. `repository_sync_jobs` gains `params` and carries `kind = 'analyze'` jobs. `contributions` gains `proposal_key` (idempotent materialisation), `source_status` (current|changed|removed; historical validity) and `owner_edited_at` (AI can never overwrite). No existing table or trust rule changed. Contract and rules: `M16FG_INTELLIGENCE.md`.
