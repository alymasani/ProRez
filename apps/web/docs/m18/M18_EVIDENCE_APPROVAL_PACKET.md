# M18 — Consolidated Evidence Approval Packet (16 GitHub-Derived Proposals)

**Generated from Live Production M16 Extraction (`2026-12-11`, Codex `gpt-6.2-sol` medium) `[V]`**  
**Status:** All 13 materialized proposals sit safely in `state = 'needs_review'`, `ownership = 'unverified_inferred'` (0 auto-approved). The 3 ProRez proposals sit cached in `repository_analyses` ready to materialize at 0 extra model calls once a ProRez `Experience` is created and linked.

---

## A. `alymasani/ParaGuardian` (`f4049646e3a1`, 8/8 = 100% Owner Commits, Sole Software Developer Confirmed)

> **Owner Context:** Garmin-sponsored university engineering capstone; owner confirmed sole software developer (hardware excluded). Firmware implementation verified at `f4049646e3a1`; hardware flight validation remains separate from firmware implementation.

| # | Proposed Accomplishment | Technical Mechanism & Source Files | Status / Verification | Overlap | Recommended Disposition |
|---|---|---|---|---|---|
| **PG-1** | **Attitude and vertical navigation contracts with quality diagnostics** | Body-to-ENU quaternion convention, positive-up vertical state, separate estimate/compute timestamps, distinct stale/gated/faulty outcomes (`AttitudeTypes.hpp`, `NavigationTypes.hpp`) | Implemented; compile-time static assertions | Complements reconciled `fusion` bullet | **APPROVE** (ownership: `owner_confirmed`, involvement: `designed`/`implemented`) |
| **PG-2** | **Configurable validation, calibration, and redundancy policy** | Centralized sample-age/plausibility limits, gyro/baro calibration acceptance, redundant sensor voting with skew allowance & reinstatement hysteresis (`Components/Processing/*`) | Implemented; unit-testable aggregate defaults | New mechanism (previously missing) | **APPROVE** (`owner_confirmed`, `implemented`) |
| **PG-3** | **Portable peripheral interfaces and binary protocol helpers** | Hardware-agnostic SPI/peripheral abstractions & binary framing helpers (`Components/BSP/HalSpiDevice.*`) | Implemented | Complements reconciled `acquisition` bullet | **MERGE** into acquisition or **APPROVE** (`owner_confirmed`, `implemented`) |
| **PG-4** | **Shared sensor sample model and fixed-size preprocessing math** | Fixed-size allocation-free sample structs & deterministic preprocessing (`ProcessedSensorFrame.hpp`, `SensorMessage.hpp`) | Implemented | Complements `acquisition` | **APPROVE** (`owner_confirmed`, `implemented`) |
| **PG-5** | **Per-device authenticated API with replay protection** | Device-scoped auth & replay-protected telemetry/SOS backend endpoints (`Backend/*`) | Implemented | New backend capability (previously missing!) | **APPROVE** (`owner_confirmed`, `implemented`) |
| **PG-6** | **Opt-in SMS integration with an offline provider** | Pluggable SMS alert delivery with offline test provider (`Backend/*`) | Implemented | Minor sub-feature of SOS | **MERGE** with PG-7 (SOS incident processing) |
| **PG-7** | **Durable, revision-aware SOS incident processing** | Persistent revision-aware incident state machine & automatic SOS delivery (`Backend/*`, Milestone 8) | Implemented | New full-stack/safety capability | **APPROVE** (`owner_confirmed`, `implemented`) |
| **PG-8** | **Configured preemptive scheduling and Cortex-M interrupt priorities** | FreeRTOS preemptive task priorities & Cortex-M NVIC configuration (`Inc/FreeRTOSConfig.h`, `TaskSupervisor.*`) | Implemented | Partially overlaps `acquisition` | **CORRECT / MERGE** (keep only if paired with custom `TaskSupervisor` fault handling; drop boilerplate config) |
| **PG-9** | **Defined the STM32H7 HAL driver and clock configuration** | STM32CubeMX-generated HAL & clock tree header config (`Inc/stm32h7xx_hal_conf.h`) | Generated config | Generated boilerplate | **REJECT** (generated CubeMX config is not a substantial personal engineering accomplishment) |

---

## B. `UCSOAR/AvionicsPropulsionPipeline` (`1e8dd8df07ff`, Shared Team Repo — 4/50 Recent Commits by `alymasani`)

> **Attribution Safeguard:** Recent PR history confirms owner authored `Cal row backend aly (#26)`, `Svelte sidebar aly (#22)`, and `Frontend connection aly (#9)`. Do NOT infer personal ownership of teammates' backend handlers without PR verification.

| # | Proposed Accomplishment | Technical Mechanism & Source Files | Status / Verification | Overlap | Recommended Disposition |
|---|---|---|---|---|---|
| **SOAR-1** | **Cache-backed archive previews and selective data retrieval** | On-demand cache tree lookup & selective chunk retrieval (`internal/controllers/*`) | Implemented | Overlaps existing SOAR static-fire chunk-loading bullet | **CLARIFY / MERGE** (confirm personal PR authorship before approving) |
| **SOAR-2** | **Google OAuth sign-in and signed browser sessions** | OAuth2 login flow & signed session middleware (`internal/middlewares/*`) | Implemented | New | **CLARIFY** (confirm whether owner or teammate authored OAuth middleware) |
| **SOAR-3** | **LabVIEW measurement ingestion with source-file retention** | Multipart `.lvm` upload validation, cache-tree parsing, stream rewind & archival (`internal/controllers/post_upload_static_fire.go`) | Implemented | Overlaps SOAR static-fire pipeline | **CLARIFY** (confirm personal PR authorship) |
| **SOAR-4** | **Configured backend startup and HTTP lifecycle** | Go entrypoint wiring storage init, TOML config, and HTTP timeouts (`cmd/soarpipeline/soarpipeline.go`) | Implemented | Boilerplate wiring | **REJECT** (standard entrypoint boilerplate, not a resume-worthy accomplishment) |

---

## C. `alymasani/ProRez` (`b7f5af0c634f`, Cached in `repository_analyses` — Ready to Materialize at 0 Model Calls)

> **Attribution Note:** Independent product development (owner-directed architecture, data modeling, orchestration, and AI-assisted engineering). Requires creating/linking a ProRez `Experience` (`kind = 'project'`, `title = 'ProRez — Personal Career Intelligence Platform'`) to materialize these 3 cached proposals + extract additional AI-assisted engineering & worker orchestration evidence.

| # | Cached Accomplishment | Subsystem / Capability | Status | Recommended Disposition |
|---|---|---|---|---|
| **PR-1** | **Application workspace persistence and document version history** | Immutable versioned `ResumeArtifact`/`CoverLetterArtifact` persistence & DB-trigger lineage (`apps/web`) | Implemented & tested | **APPROVE** (after linking ProRez experience; directly supports backend + DB + AI-assisted engineering) |
| **PR-2** | **Version-aware document layout and template settings** | Single-block HTML → Chromium PDF + OOXML DOCX renderer & format snapshots (`apps/web`) | Implemented & tested | **APPROVE** (after linking ProRez experience) |
| **PR-3** | **Structured job requirements and evidence matching for contextual ATS** | Hybrid LLM + deterministic ATS requirement decomposition, qualification scoring, and fact guard (`apps/web`) | Implemented & tested | **APPROVE** (after linking ProRez experience; directly answers Kepler `R14` AI-assisted engineering tools!) |

---

## Summary Counts (Exact 16-Proposal Reconciliation)
- **ParaGuardian (9 materialized `needs_review`):** 5 **Approve** (`PG-1`, `PG-2`, `PG-4`, `PG-5`, `PG-7`), 2 **Merge** (`PG-3` into acquisition, `PG-6` into PG-7), 1 **Correct/Merge** (`PG-8` with `TaskSupervisor`), 1 **Reject** (`PG-9` CubeMX generated HAL/clock config) → **9/9 accounted for** (adds 5–6 net new distinct eligible contributions once approved/merged).
- **SOAR `AvionicsPropulsionPipeline` (4 materialized `needs_review`):** 3 **Clarify/Merge** (`SOAR-1`, `SOAR-2`, `SOAR-3` pending personal PR confirmation), 1 **Reject** (`SOAR-4` Go entrypoint boilerplate) → **4/4 accounted for**.
- **ProRez (3 cached in `repository_analyses`, 0 extra model calls):** 3 **Approve** (`PR-1`, `PR-2`, `PR-3` once linked to a ProRez independent-product `Experience`) → **3/3 accounted for**.
- **Total:** **16/16 proposals accounted for** (net eligible contributions increase from **68 → ~76–77** after approvals/merges, NOT a blind 1:1 sum).
