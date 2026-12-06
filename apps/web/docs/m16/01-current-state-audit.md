# M16A: Current-state audit of the master résumé and evidence ecosystem

Audited 2026-12-05 (session date), from source. Every claim names a file, function, table or command. Status labels: **VERIFIED** (read in source or run here), **HYPOTHESIS** (inferred, not tested), **BLOCKED** (could not be done in this environment), **PENDING HUMAN ACCEPTANCE**.

## 0. Repository state at the start of M16

| Item | State |
|---|---|
| Branch / HEAD | `main` at `478cb6a` "M15: Resume Composition Intelligence (flag-gated, default off)", equal to `origin/main`. VERIFIED (`git log`, `git status -sb`). |
| M15 | **Committed**, not uncommitted. `CONTEXT.md` still says "M15 … is in the working tree, uncommitted"; that sentence is stale (fixed in this phase). M14A `4ec462b`, M14B `c4f2455`, M15 `478cb6a` are the three newest commits. |
| Uncommitted work | `apps/web/.gitignore` (two `/env` ignore rules, owner's), and 3 one-line test fixes made in this session (`lib/studio/luna.test.ts`, `lib/studio/gemini.test.ts`, `lib/intelligence/m14a.test.ts`: `PROREZ_CODEX_BIN: "/bin/sh"` to `process.execPath`, so they pass on Windows). Untracked `.vscode/`. None of this is M16 and none was reset or discarded. |
| M15 default | `PROREZ_INTEL_COMPOSER` unset means `m14` (`lib/composition/studio.ts:32-35`). Unchanged by M16A/B. |
| Checks run for this audit | `npx tsc --noEmit` exit 0 (after `next typegen`), `npm run lint` 0 problems, `npm test` 788/788 (66 files). DB tests, DB e2e: **BLOCKED** (no PostgreSQL/Docker on this PC). Production build not run. |
| Secrets | Env files were placed in `apps/web` and are git-ignored (`.env*`). Not opened, printed or committed. |

## 1. Where candidate information lives today

### 1.1 Tables (`prisma/schema.prisma`)

| Table (model) | Role | Key facts |
|---|---|---|
| `app_users` (`AppUser`) | Owner identity | `skills_version` is bumped on every skills/evidence/experience/accomplishment change and is the recommendation cache key (`lib/recommend/service.ts:26,118-123`). |
| `master_resumes` (`MasterResume`, schema:2072) | One row per user | Header, `summary`, `awards` JSON (`{text, verification}`), `letter_preferences` JSON, `version`. `letter_preferences` is overloaded: template, per-application formats, writing preferences **and the Gemini AI consent record** (`master.ts:32`). |
| `experiences` (`Experience`, schema:1560) | Employment, project, education, certification, hackathon, open_source, research, training, work_sample | `achievements text[]` and `technologies text[]` are denormalised copies. `source` in `manual/imported/document/project_builder`; `source_ref` unique per user. Composite unique `(id, user_id)` used as a tenant-safe FK target. |
| `resume_accomplishments` (`ResumeAccomplishment`, schema:2093) | One résumé bullet each | `text`, `verification` (`verified/needs_verification/unverified`), `note`, `position`, `archived`, `source`, `tags text[]`. FK `(experience_id, user_id)` to experiences. No reference to `tags` exists in `lib/studio`, `lib/composition`, `lib/intelligence` or `lib/skills` (grep count 0): an unused column. |
| `skills`, `skill_aliases`, `skill_relationships` | Global canonical catalogue | Seeded from `lib/skills/catalog.ts`. Technology-level only. |
| `user_skills` (`UserSkill`) | Owner's claim per skill | `verification` has six states (`user_confirmed, document_supported, project_supported, inferred, unverified, rejected`); proficiency self vs evidence; years. |
| `skill_evidence` (`SkillEvidence`) | Links a skill to an experience | Four states (`user_confirmed, inferred, unverified, rejected`), `supporting_text`. Unique `(user, skill, experience)`. |
| `projects` (`Project`, schema:893) | Legacy global project table | **No `user_id`**. Unique `(repo_owner, repo_name)`. Only reader that matters: `importProjectHistory` (`lib/skills/service.ts:148`) copies non-demo rows into `experiences`. |
| `project_builds` … `project_publications` (M5) | AI Project Builder | Own queue/lease tables, own `project_ai_usage` ledger, GitHub **write** path via `gh` CLI (`lib/projects/github.ts`). Output enters the master record as `experiences.source='project_builder'` (`lib/projects/publish.ts:57-75`). |
| `resume_artifacts`, `cover_letter_artifacts` | Immutable generated versions | `content` JSON, `content_hash`, `approval` JSON that stores `evidenceHash` (`lib/studio/service.ts:387`). Trigger-enforced immutability. |
| `document_checks` | Cached analyses | Unique `(artifact_id, kind, provider, job_description_hash, schema_version)`. Intelligence caches (`intel:review`, `intel:ats-context`, `intel:bank:*`) are keyed by `evidence.hash` (see 1.4). |
| `workflow_runs` | Studio task queue | `application_id` NOT NULL, `task` CHECK limited to six kinds, lease columns, open-run dedupe index (migration `20261230000000`, lines 153-155). |

### 1.2 Writers (every code path that modifies candidate information)

| Writer | Writes | Bumps `skills_version` |
|---|---|---|
| `lib/studio/master.ts` `importMasterResume` (:332) | `master_resumes`, `experiences`, `resume_accomplishments` (Markdown import; never overwrites text; matches by 0.6 word-overlap `similarity`, :301) | yes |
| `master.ts` `updateAccomplishment` (:401), `addAccomplishment` (:414) | accomplishments; `syncAchievements` (:384) rewrites `experiences.achievements` | update: yes; add: **no** |
| `master.ts` `saveMasterHeader` (:395) | `master_resumes` (+`version`) | no |
| `lib/skills/service.ts` `saveUserSkill`, `saveExperience`, `saveSkillEvidence`, `removeProfileRecord`, `importProjectHistory` | skills, experiences, evidence | yes (`changed`, :45) |
| `lib/projects/publish.ts` (:57-75) | `experiences` upsert, `skill_evidence` upsert | yes |
| `lib/studio/service.ts` (:505, :578-583) | `master_resumes.letter_preferences` (templates, formats, AI consent) | no |
| `app/profiles/actions.ts:52` | bumps `skills_version` only | yes |

Finding: `addAccomplishment` does not bump `skills_version`, so recommendations built on `experiences.achievements` can be stale after adding a bullet. VERIFIED by reading `master.ts:414-424`. (Pre-existing, outside M16 scope; the new model must not copy this.)

### 1.3 Readers and the single seam

`loadEvidence(db, userId)` (`lib/studio/master.ts:43`) is the **single read seam** for résumé intelligence. It loads `master_resumes`, all `experiences` with all accomplishments, and non-rejected `user_skills`, then returns the `Evidence` object and a content `hash` (:73). It has 15 call sites: `lib/studio/service.ts` (4), `lib/studio/worker.ts` (6, including `pseudonymsFor`), `lib/studio/load.ts` (2), `lib/intelligence/service.ts` (2), and `master.ts:333` (import). VERIFIED by grep.

```mermaid
flowchart LR
  subgraph Writers
    W1[master.ts import/update/add] --> DB
    W2[skills/service.ts] --> DB
    W3[projects/publish.ts M5] --> DB
    W4[studio/service.ts prefs+consent] --> DB
  end
  DB[(experiences / resume_accomplishments / user_skills / skill_evidence / master_resumes)]
  DB --> LE[loadEvidence -> Evidence + hash]
  LE --> BASE[baseResume deterministic]
  LE --> IEP[intelligence/evidence.ts evidencePack]
  LE --> M15U[composition/evidence.ts evidenceUnits -> EvidenceUnit]
  LE --> GUARD[studio/facts.ts guardResume/guardLetter]
  LE --> HASH[evidence.hash in cache keys + approval snapshots]
  IEP --> FRESH[intelligence/fresh-generation.ts M14B]
  M15U --> COMP[composition/pipeline.ts M15]
  DB --> REC[recommend/service.ts: user_skills + user_confirmed skill_evidence]
  DB --> GAP[projects/gap.ts + projects/service.ts: user_skills, experiences.achievements]
  DB --> TG[telegram/commands.ts: skills_version]
```

Non-`loadEvidence` readers read the raw tables: recommendations (`lib/recommend/service.ts:26-28`, only `user_confirmed` evidence, max 300 skills/1000 evidence), project gap analysis (`lib/projects/gap.ts:217-241`, `lib/projects/service.ts:68-69`, which reads `experiences.achievements`), the Skills page (`lib/skills/service.ts:48-63`, caps 300 experiences and 600 evidence rows), and the master page (`app/resumes/master/page.tsx` via `loadMasterPage`).

### 1.4 Caching and invalidation

- `evidence.hash` = `contentHash` of header, summary, awards, experiences (with accomplishments), skills and `masterVersion`, **excluding** `letterPreferences` (`master.ts:73`). It is part of: the contextual ATS key (`ats-context.ts:205`), the review and letter-review cache keys (`intelligence/tasks.ts:268,309`), the M15 bank key (`composition/pipeline.ts:99`), fresh-generation keys (`fresh-generation.ts:709`), and the approval snapshot (`studio/service.ts:387`).
- Consequence for M16: **any change to what `loadEvidence` returns invalidates every cached analysis for every user whose hash changes.** The new layer must keep the legacy hash byte-identical until a user actually has structured evidence (see architecture ADR-4).
- `document_checks` uses `provider` and `schema_version` in its unique key; GitHub-derived evidence must add an evidence-source version rather than a new cache table.

## 2. Findings by audit area

1. **Schema and relationships.** Tenant isolation is by composite FKs `(id, user_id)` (`experiences_id_owner_key`; `skill_evidence_experience_fkey`, `resume_accomplishments_experience_fkey`). Reuse this pattern. No table can express a repository, a source reference, a metric, a contribution, a competency, or ownership.
2. **Master résumé model.** One bullet = one accomplishment = one string. Everything structured (metrics, technologies, mechanism, ownership, status) is inferred from the string at read time. VERIFIED: `lib/composition/evidence.ts:38-52` (`deriveFacts`), :64-69 (`statusOf`), :79-83 (hard-coded limitations "methods, constraints and trade-offs are not structured (legacy text-only record)").
3. **Master skills.** Technology-level only (`lib/skills/catalog.ts`); no capability layer. `user_skills.verification` and `skill_evidence.verification` are separate vocabularies from `resume_accomplishments.verification`.
4. **Projects and experience management.** A project is an `experiences` row (`kind` project/hackathon/open_source/research/work_sample). There is no concept of several repositories per project, and the only repo fields live on the unrelated global `projects` table and on `project_publications` (M5).
5. **Existing GitHub integration.** **Write-only and desktop-bound.** `lib/projects/github.ts` wraps the `gh` CLI (`whoami`, `canPublishTo`, `repoExists`, `createRepo`, `push`) for M5 publication, which is still unapproved. There is no GitHub **read** code, no stored token, no repository table. Grep for "github" in `lib/` finds only M5 code, taxonomy entries (e.g. `github-actions`), fixtures and the Lever docs link. VERIFIED.
6. **Résumé generation and composition.** M14B: `evidencePack` (`lib/intelligence/evidence.ts:134`) aliases records (E1/A1…) and sends bullets plus `technologies` at experience level and `description.slice(0,600)`. Per-bullet technology attribution is therefore impossible (matches the M15 blind-review concern "technologies may require experience-specific attribution"). M15: `evidenceUnits` (`composition/evidence.ts:71`) derives units 1:1 from accomplishments; `retrieve` bounds at 40/60 units (:224). The extension hooks exist but are unused: `EvidenceUnit.structured?` and `limitations` (`composition/types.ts:100-103`).
7. **Contextual ATS and job interpretation.** `lib/intelligence/ats-context.ts` validates AI matches against accomplishment/experience refs by id (`aiUnitMatches`, `composition/evidence.ts:118`). Any new evidence source must keep stable ids that these refs can name.
8. **Evidence and fact guard.** `guardResume` (`studio/facts.ts:170`) resolves a bullet's `sourceIds` through `accomplishmentIndex` (`master.ts:85`) and checks numbers (`numbersIn`, facts.ts:31), concepts (`conceptSupport`, :79), wrong-entry use (:149) and "to confirm" entries (:151). It only understands **accomplishment ids inside `Evidence.experiences[]`**. New structured evidence must be projected into that shape or the guard will mark it unsupported.
9. **AI provider abstractions.** `StudioProvider.generate(GenerateRequest{system,prompt,schema,pseudonyms})` returning `GenerateResult` with `Usage` (tokens, latency, cost, requested vs served model) in `lib/studio/providers.ts:34-71`; router with fallback (`router.ts`); Codex CLI, Claude CLI, OpenAI, Gemini. Reusable as is. Consent is **Gemini-only** (`aiConsent.gemini`, `ai-status.ts`); Codex/OpenAI need none today because the content is the owner's own résumé.
10. **Background worker.** One process (`scripts/sync-worker.ts`) hosts lanes: board sync, career automation, M5 project worker, studio worker (`startStudioWorker`). Leases use `FOR UPDATE SKIP LOCKED` (`studio/worker.ts:59-64`; `projects/runner.ts:42-55`). Eight tables already carry `lease_owner`. A new lane with the same pattern fits. `workflow_runs` cannot be reused for repository jobs (`application_id` NOT NULL, `task` CHECK).
11. **Caching.** See 1.4. Bank cache `intel:bank:*` in `document_checks`.
12. **Job recommendation consumers.** Read `user_skills` and `user_confirmed` `skill_evidence` only. Not affected unless M16 changes those tables' semantics. It must not (additive only).
13. **Frontend and routes.** `app/resumes/master/page.tsx` (141 lines) with `masterAction` Server Action (`actions.ts`, intents header/import/update/add/preferences); `app/skills/page.tsx` + `app/skills/actions.ts`; Resume Studio components under `components/studio/`. Mutations go through `requireMutationAccess()`; reads through `requireOwner()`.
14. **Auth and RLS.** All application tables `ENABLE ROW LEVEL SECURITY` with `REVOKE ALL` from `anon`/`authenticated` (e.g. M6 migration lines 179-187) and **no `CREATE POLICY` anywhere** in `prisma/migrations` (grep: 0). Isolation relies on the server connecting with a privileged role and every query filtering by `userId`. HYPOTHESIS (verify in M16C): the connection role bypasses RLS; if it does not, existing code could not work. New tables must copy this posture and be tested for cross-user reads.
15. **Test coverage touching this area.** Unit: `lib/studio/studio.test.ts`, `adversarial.test.ts`, `lib/composition/composition.test.ts`, `lib/intelligence/m12.test.ts`. DB: `tests/db/studio.db.test.ts`, `milestone4.db.test.ts`, `intelligence.db.test.ts`, `m12-review-loop`, `m13-contextual`, `m14a-live-reliability`, `m14b-fresh-generation`. Recorded by CONTEXT.md: unit 788, DB 229, e2e 124 passed / 100 skipped. Not rerun here (DB BLOCKED). No test covers GitHub, repositories, metrics as structured data, or ownership.

## 3. Findings by category

**Duplicate sources of truth**
1. `experiences.achievements[]` vs `resume_accomplishments` (kept equal by `syncAchievements`, one way).
2. `experiences.technologies[]` vs `user_skills` vs `skill_evidence` vs technologies mentioned in bullet text. `facts.ts` and `composition/evidence.ts` each re-derive them.
3. Two skill vocabularies: `lib/skills/catalog.ts` (ids like `cpp`, `aws`) and `lib/ats/taxonomy.ts` (ids like `github-actions`, with `satisfiers`). The guard and M15 use the ATS taxonomy; recommendations use the catalogue.
4. Three verification vocabularies (accomplishment 3 states, skill 6 states, evidence 4 states) plus `awards[].verification` inside JSON.
5. Two number/metric extractors: `numbersIn` (facts.ts:31) and `metricFacts` (composition/evidence.ts:25).
6. `projects` (global, legacy) vs `experiences(kind=project)` vs `project_builds`.

**Weakly structured data.** Metrics, ownership, mechanism, status, team context and baselines exist only as prose. Awards and links are JSON. `letter_preferences` mixes settings and consent.

**Missing relationships.** Experience to repositories; accomplishment to source (commit, file); technology to the specific accomplishment that used it; accomplishment to competency; metric to its baseline.

**Information lost during retrieval.** Technologies attach to the experience, not the bullet; description is cut to 600 characters (`evidence.ts:180`); `loadEvidence` forces `project_builder` accomplishments to `unverified` regardless of the stored value (`master.ts:61`); M15's bank prompt sees units, not subsystems; ranges and approximations survive only as characters in a bullet.

**Reusable now.** The `loadEvidence`/`Evidence` seam, the tenant-safe composite-FK pattern, the lease/`SKIP LOCKED` queue pattern, `StudioProvider`/`Usage`/router, `document_checks` caching, `similarity()` for duplicate candidates, `EvidenceUnit.structured/limitations`, `evidenceHash` in cache keys, the immutable approved-version design, `PROREZ_INTEL_COMPOSER` flag semantics.

**Migration risks**
- Cache invalidation storm if `Evidence.hash` changes shape (see 1.4).
- `Experience` is read by 8+ modules; changing columns' meaning is unsafe, adding nullable columns is safe.
- `sourceIds` in stored résumé versions reference accomplishment ids; those ids must stay resolvable forever.
- Remote migrations require `PROREZ_ALLOW_REMOTE_MIGRATIONS=true` and owner approval (CONTEXT.md). Local DB tests need PostgreSQL 17, which is **not installed here (BLOCKED)**.
- Supabase pooled connections (port 6543) are rejected by cutover tooling; use 5432 (CONTEXT.md).

**Performance bottlenecks**
- `loadEvidence` loads every experience and accomplishment and hashes them on each call; 15 call sites, several per studio action. Fine at hundreds of rows; thousands of structured claims and sources must **not** be loaded wholesale. Hence a bounded, version-keyed projection.
- Skills page caps (300/600) silently truncate.
- Repository analysis is new load: file reads, hashing and AI calls must be budgeted per run.

**Security and privacy**
- Content going to Gemini is pseudonymised and consent-gated (`gemini.ts`, `ai-status.ts`). Repository source code is a different data class (possibly private, possibly third-party code or secrets). The Gemini free tier may be read by humans (`gemini.ts:19-20`), so private repository content must never reach it without explicit per-repository authorization. Codex/OpenAI also transmit data off-device.
- No credential storage for GitHub exists. Tokens must stay out of prompts, logs, browser code and DB rows.
- `gh` CLI login on this desktop has publish (write) scope for M5; reusing it for reads would violate least privilege.
- Repository text (README, comments) is untrusted; the existing fact guard and `scanSecrets`/`qa.ts` rules (`lib/projects/qa.ts:41` has a GitHub-token pattern) can be reused for secret detection.

## 4. M15 benchmark and review state (no human acceptance invented)

Source: `apps/web/docs/benchmarks/intel-m15-2026-12-05/summary.md`. All data is **synthetic**; labels were assigned by the author, not by humans.

| Result | Value | Label |
|---|---|---|
| Dev set (16 postings), arm E full vs A legacy | PDF fill 0.926 vs 0.919; essential recall 1.000 vs 0.818; blocking guard issues 0 | VERIFIED (synthetic) |
| Sealed holdout (12 postings) arm E | fill 0.957, 0 blocking, 0 overflow; recall not measured (no labels) | VERIFIED fill / PENDING recall |
| Live pilot (Sol medium, synthetic, 15 calls) | 15/15 succeeded, 222k in / 50k out tokens, 931 s; writer bank 13-27 AI candidates per call, 0 rejected | VERIFIED |
| Evidence-limited posting (`m15-rivian-like-de`) | M15 fill 0.803 flagged `evidence_limited`; M14B 0.73 unflagged | VERIFIED (synthetic) |
| Scoring constants (60C+35A+5B-P, fill-shortfall weight 20, R = 0.045) | calibrated on dev only | HYPOTHESIS |
| Human blinded comparison M14B vs M15 | not run | PENDING HUMAN ACCEPTANCE |

Blind keys and packets located (paths only; **the key files were not opened**): `docs/benchmarks/intel-2026-12-04/blind/key.json`, `intel-m12-2026-12-04/blind/key.json`, `intel-m12-2026-12-04/holdout/blind/key.json`, `intel-m15-2026-12-05/live/blind-key.{m12-backend,m12-embedded,m12-h-systems,m15-rivian-like-de}.json`, packets `intel-m15-2026-12-05/live/blind-packets.md`. Raw model-judge and model-review outputs (not human) exist under `intel-m12-2026-12-04/raw/{judge,review}` (8 and 32 files) and `holdout/raw/{judge,review}` (4 and 8). Those are engine-generated; none is human acceptance. The M15 blind-review concerns listed in the M16 brief (lost quantified accomplishments, project complementarity, skills categorisation, technology attribution, compression, coverage vs quality, insufficient granularity) come from the owner's brief; this audit did not re-derive them.

## 5. Gaps that block parts of M16

| Item | Status |
|---|---|
| PostgreSQL 17 (Docker or native) for `npm run test:db`, migration tests and DB e2e | BLOCKED on this PC; owner decision needed |
| `TEST_DATABASE_URL`/`E2E_DATABASE_URL` pointing at `*_test` / `*_e2e` | Present in `apps/web/.env` as keys; targets not inspected |
| GitHub read credential | None exists; decision in `02-evidence-architecture.md` section 10 |
| Repository AI-processing authorization policy | None exists; decision in section 10 |
| Codex sign-in on this PC | not verified (not needed until live analysis) |
