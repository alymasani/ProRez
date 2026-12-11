# 02 — Database Schema, Master Evidence & M16 GitHub Intelligence

## 1. Complete Database Inventory (`apps/web/prisma/schema.prisma`, 55 Models, 20 Migrations) `[V]`

| Subsystem | Models / Tables | Ownership / Purpose | Status & Notes |
|---|---|---|---|
| **Jobs, Sources & Freshness (8)** | `JobSource`, `JobPosting`, `JobLocation`, `SourceObservation`, `JobRevalidation`, `JobDescriptionSnapshot` (trigger-immutable), `JobEvent` (append-only), `JobMatch` | Canonical deduplicated jobs, ATS sightings, immutable JD snapshots | **Active.** `JobMatch` is partially superseded by `JobRecommendation` (M4). |
| **Search Profiles & Matching (5)** | `SearchProfile`, `ProfileCriteria`, `SearchProfileVersion`, `JobProfileEvaluation`, `JobProfileMatch` | Multi-profile targeting & `2c.1` matching | **Active.** |
| **ATS Boards & Discovery (8)** | `EmployerBoard`, `BoardSyncRun`, `Company`, `DiscoveryCandidate`, `DiscoveryEvidence`, `DiscoveryRun`, `DiscoveryQuery`, `DiscoverySchedule` | Public ATS board registry, leased syncs & Tavily discovery | **Active** (discovery off in cloud `.env`). |
| **Applications & Studio (9)** | `Application`, `ApplicationInterview`, `ApplicationEvent` (append-only), `WorkflowRun`, `ResumeArtifact` (immutable), `CoverLetterArtifact` (immutable), `DocumentCheck`, `ApprovalRequest`, `UserSettings` | Studio task queue, immutable versioned documents, cached reviews, submission lineage | **Active.** DB triggers enforce artifact immutability and pin `submittedResumeId`/`submittedCoverLetterId`. |
| **Legacy Projects vs M5 Builder (12)** | Legacy: `Project`, `ProjectJob`. M5: `ProjectBuild`, `ProjectGapAnalysis`, `ProjectProposal`, `ProjectBlueprint` (immutable once approved), `ProjectTask`, `ProjectExecution`, `ProjectExecutionEvent`, `ProjectTestResult`, `ProjectQualityReview`, `ProjectPublication`, `ProjectAiUsage` | Early demo projects vs full M5 autonomous builder | **M5 Active/Accepted;** `Project`/`ProjectJob` are legacy demo tables still backing `/projects`. |
| **Accounts, Vault, Skills, Recs, Telegram (14)** | `AppUser`, `CareerDocument`, `CareerDocumentVersion` (immutable), `Skill`, `SkillAlias`, `SkillRelationship`, `UserSkill`, `Experience`, `SkillEvidence`, `MasterResume`, `ResumeAccomplishment`, `JobRecommendation`, `RecommendationFeedback`, `RecommendationPreferences`, `TelegramConnection`, `TelegramLinkToken`, `TelegramState`, `TelegramProcessedUpdate`, `NotificationPreferences`, `NotificationOutbox`, `NotificationDeliveryAttempt` | Tenant root, private docs, 102-skill catalog, master résumé, recommendations (`v4`), Telegram bot | **Active.** `NotificationPreferences.technicalInternships` added in uncommitted migration `20270110000000`. |
| **M16 Master Profile & GitHub Evidence (14)** | `Repository`, `RepositorySnapshot`, `RepositorySubsystem`, `RepositorySyncJob`, `RepositoryAnalysis`, `EvidenceSource`, `Contribution`, `EvidenceClaim`, `EvidenceMetric`, `ClaimSource`, `ContributionSkill`, `Competency`, `ContributionCompetency`, `EvidenceEvent` | Tenant-isolated (`(parent_id, user_id)` composite FKs + RLS) structured evidence & GitHub indexing | **Migrated & Active** (via backfill; repo sync/AI lanes opt-in). |

> **Migration Hazard `[V]`:** M16's migration (`20270105000000_milestone16_master_profile`) contains 4 hand-written PostgreSQL 15 `ON DELETE SET NULL (col)` composite FKs that Prisma declares as `NoAction`. Running `prisma migrate dev` and accepting its diff will silently reset them to `NO ACTION`.

### Core Domain Entity Relationship Diagram `[V]`

```mermaid
erDiagram
    AppUser ||--o{ Experience : owns
    AppUser ||--o{ MasterResume : owns
    AppUser ||--o{ Repository : links
    Experience ||--o{ ResumeAccomplishment : legacy_bullets
    Experience ||--o{ Contribution : structured_evidence
    Repository ||--o{ RepositorySnapshot : snapshots
    Repository ||--o{ RepositorySubsystem : subsystems
    Repository ||--o{ Contribution : provenance
    Contribution ||--o{ EvidenceClaim : atomic_claims
    Contribution ||--o{ EvidenceMetric : verbatim_metrics
    Contribution ||--o{ ContributionSkill : tech_links
    Contribution ||--o{ ContributionCompetency : competency_links
    EvidenceClaim }o--o{ EvidenceSource : ClaimSource
    JobPosting ||--o| Application : tracks
    Application ||--o{ ResumeArtifact : versions
    Application ||--o{ CoverLetterArtifact : versions
    Application ||--o{ ApplicationInterview : stages
    Application ||--o{ ApplicationEvent : audit_log
    ResumeArtifact ||--o{ DocumentCheck : cached_reviews
```

---

## 2. Master Résumé & M16 Evidence Architecture (15 Key Questions) `[V]`

1. **Master evidence unit:** `EvidenceClaim` is the atomic traceable/approvable unit; downstream in Studio, `EvidenceUnit` projects a `Contribution` into `EvidenceAccomplishment.structured` (`lib/profile/projection.ts`).
2. **Accomplishment vs Contribution vs Claim:** `ResumeAccomplishment` = legacy text bullet; `Contribution` = one distinct engineering accomplishment (1:1 optional link via `legacyAccomplishmentId`); `EvidenceClaim` = one checkable factual sentence (`action|mechanism|technology|outcome|validation|ownership|status|context`).
3. **Multiple claims per contribution:** Yes (`Contribution` 1:N `EvidenceClaim`, unique `(contributionId, statementHash)`).
4. **Dozens of accomplishments per project:** Supported natively (`PROFILE_ROW_LIMIT = 1500` in `lib/profile/load.ts`).
5. **Technical mechanisms:** Stored in `Contribution.detail.mechanism` and/or `EvidenceClaim(claimType='mechanism')`, projected into `StructuredEvidence.mechanism`.
6. **Metrics:** Stored in `EvidenceMetric` (`baselineLow/High`, `resultLow/High`, `qualifier`, verbatim `originalText`, `attribution`). Ranges/approximations are never collapsed.
7. **Personal responsibility:** Orthogonal `ownership` (`owner_confirmed|authored|reviewed_maintained|team|repo_capability|unverified_inferred`) × `involvement` (`led|implemented|designed|integrated|tested|audited|reviewed|maintained|collaborated|unknown`).
8. **Team vs individual work:** `checkAttribution()` (`lib/profile/attribution.ts`) blocks sole-ownership verbs (`led`, `implemented`, `designed`) on `team` ownership unless properly framed.
9. **Planned vs completed:** `Contribution.implementationStatus` (`implemented|tested|experimental|planned|abandoned|unknown`). `planned` is always excluded; `unknown` is excluded for AI/GitHub origins.
10. **Eligibility for generation:** Single predicate `documentEligibility()` requires `state='approved'`, `disclosure='public'`, `ownership` not `repo_capability`/`unverified_inferred`, not `planned`, not `unknown` (AI/GitHub), not removed-unconfirmed, and `repositoryDisclosure='allowed'` (if repo-linked).
11. **Excluded types:** Rejected, unapproved, confidential/redacted, denied/undecided repos, planned, unverified AI/GitHub, and `source='project_builder'` (hard-forced `unverified` in `lib/studio/master.ts:71`).
12. **Legacy vs structured consumption:** Controlled by `PROREZ_INTEL_EVIDENCE=legacy|structured` (code default `legacy`, **production `.env.supabase.local` = `structured`** `[V]`). In `structured` mode, `loadEvidence()` unions legacy bullets with `projectStructured()`.
13. **Semantic cache stability:** `semanticHash()` excludes SHAs/timestamps/sources so repo re-syncs do not invalidate résumé caches.
14. **Multi-competency support:** `ContributionCompetency` links to seeded `competencies`, **but** deterministic retrieval does not yet score complementary competencies (`M16I_INTEGRATION.md:44`). Under Direct V2.1, all eligible units reach the LLM directly, bypassing this retrieval limitation.
15. **Cross-sector reframing:** Supported at the LLM writing layer (Direct V2.1 sees full structured mechanisms/metrics/competencies and reframes per JD without altering facts).

---

## 3. GitHub Intelligence (M16) Pipeline & Incremental Sync `[V]`

```mermaid
flowchart LR
    Auth["Read-Only PAT (PROREZ_GITHUB_*_TOKEN)"] --> Link["Manual Link (/resumes/master/repositories)"]
    Link --> Index["Deterministic Index (commitSha + blobs -> RepositorySnapshot)"]
    Index --> Sub["Subsystem Grouping (auto or subsystemMap)"]
    Sub --> Attr["Commit/Author Analysis (suggests only, never sets ownership)"]
    Sub --> AI["Opt-In Semantic Extraction (PROREZ_REPO_AI_ENABLED + Budget)"]
    AI --> Val["Deterministic Validation & Dedup (RepositoryAnalysis cache)"]
    Val --> Prop["Materialize Proposals (state=needs_review, ownership=unverified_inferred)"]
    Prop --> Rev["Owner Review (/resumes/master/evidence)"]
    Rev --> Elig["documentEligibility() -> loadEvidence() -> Resume Studio"]
```

- **Production Status:** M16 tables are migrated and `PROREZ_INTEL_EVIDENCE=structured` is active via the 311-op backfill (68 contributions) `[V][R]`. However, `PROREZ_REPO_SYNC_ENABLED` and `PROREZ_REPO_AI_ENABLED` are **not** enabled in `.env.supabase.local` `[V]`, and historical reports show **0 linked production repositories** `[R]` — meaning GitHub-derived contributions have **not** yet entered a production résumé.
- **Incremental Sync & Idempotency:** Indexing checks `previous.commitSha === head.sha && status === 'complete'` (0 fetches if unchanged). Unchanged `RepositorySubsystem.contentHash` reuses cached `RepositoryAnalysis`. `Contribution.proposalKey` prevents duplicates; `ownerEditedAt`/approved/rejected rows are never overwritten by AI. Semantic analysis (`kind='analyze'`) is never scheduled automatically.

---

## 4. Experience Classification (`ParaGuardian`, `SOAR`, `ATCO`) `[V][R]`

`Experience.kind` has 9 values (`employment | project | education | certification | hackathon | open_source | research | training | work_sample`) — no dedicated `internship`, `design_team`, `sponsored_capstone`, or `autonomous_project` enum values `[V]`.
- **ATCO:** `employment` (Software Developer Intern). Carries 4 of 5 backfilled `EvidenceMetric` rows. Open review items in `OWNER_REVIEW_SOAR_ATCO.md` (Power Automate modular child-flow root cause, SharePoint bullet, Power BI baseline) `[V][R]`.
- **SOAR:** `employment` (Avionics Software Engineer, student design team). Previously misfiled under `education` (fixed in `master.ts:325-340`). Static-fire pipeline split into `designed` (~1M points) vs `implemented` (chunk loading) `[V][R]`.
- **ParaGuardian:** `project` (acquisition pipeline implemented; fusion pipeline in design). Currently guard-blocked on résumés until owner confirms sole software developer responsibility and sample rates; CL-B's 7-op reconciliation manifest (`f559438a03b4609d`) is prepared but not yet applied to production `[V][R]`.

---

## 5. Production Data Inventory (`[B]` Live / `[R]` 2026-12-10 Rollout)

Live read-only Supabase queries were **`[B]` Blocked** in this sandboxed environment (`EPERM` on external CA cert `D:\Side Projects\ProRez\prod-ca-2021.crt` + no outbound network). Historical verified rollout records (`PRODUCTION_ROLLOUT_RESULTS.md`, `PRODUCTION_EVIDENCE_BACKFILL.md`, 2026-12-10) report `[R]`:
- **Pre-rollout backup:** 79 tables / 10,047 total rows (`prorez-pre-studio-20261210-114645.dump`).
- **Backfilled M16 structured evidence:** 68 `contributions`, 68 `evidence_claims`, 68 `evidence_events`, 5 `evidence_metrics`, 38 `contribution_skills` (64 eligible accomplishments in Studio).
- **Linked production GitHub repositories:** 0 (reported historically; unverified live `[B]`).
- **Published autonomous M5 projects:** 0 (scanner stopped at publication approval `[R]`).
