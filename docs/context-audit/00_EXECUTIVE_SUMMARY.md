# 00 — Executive Summary

**Audited State:** `main` @ `1a2a326` (dirty working tree with uncommitted CL2–CL4 and Telegram technical-internship changes), 2026-12-10 `[V]`.

---

## 1. Current Product State

ProRez (`apps/web/`, Next.js 16 + React 19 + Prisma 7 + PostgreSQL 17/Supabase) is a **functional personal career platform** for one owner `[V]`:
- **Live & Production-Active:** Multi-ATS job board ingestion (Greenhouse, Lever, Ashby, SmartRecruiters, Workday, generic career pages), deterministic job recommendations (`ANALYSIS_VERSION=4`), Telegram bot (`@ProR3zbot`) with actionable alerts and uncommitted technical-internship filtering, Application Tracker with immutable submitted-document lineage, Master Skills & Experiences editor, and **Resume Studio M17** (`Direct V2.1` generation + `hiring-review-v3.1` + `qualification-v3` + structured evidence) `[V][R]`.
- **Implemented Offline / Flag-Gated / Opt-In:** Cover Letter Studio CL-B (`PROREZ_LETTER_WRITER=v2`, uncommitted), M16 GitHub repository indexing & AI semantic extraction (`PROREZ_REPO_SYNC_ENABLED` / `PROREZ_REPO_AI_ENABLED` opt-in), M5 Autonomous Project Builder (live-accepted, stopped at GitHub publish approval due to security defects in generated scanner), M15 Composition Intelligence (frozen/retired behind `PROREZ_INTEL_COMPOSER`) `[V]`.
- **Planned / Absent:** Telegram Quick Apply, Auto Apply / Simplify Copilot / browser form-filling (explicitly prohibited by current design), Application Answer Bank, Gmail OAuth & email tracking (schema hook `application_events.source='email'` only), AI Interview Intelligence, Application Analytics funnel dashboard `[V]`.

---

## 2. Most Important Architectural Findings

1. **Direct V2.1 Replaced M15 Composition:** M15 (`lib/composition/`, ~2,600 LOC) was frozen and retired on 2026-12-09 after losing cross-role blind review (`6.80/10` vs Direct V2.1 `8.40/10`) at ~2.5× latency and ~2× token cost `[V][R]`. Direct V2.1 passes all 63–64 eligible structured evidence units in **one** Codex `gpt-6.2-sol` call (~73s, ~21.5k in / 4.6k out) with **no** pre-generation ATS call `[V]`.
2. **M16 Structured Evidence Is Active via Backfill — Not Live GitHub Sync:** `PROREZ_INTEL_EVIDENCE=structured` is active in `.env.supabase.local` `[V]`, populated by the 311-op backfill (`240e705f19ad795c`: 68 contributions, 68 claims, 5 metrics, 38 skill links) on 2026-12-10 `[R]`. However, live GitHub repo sync (`PROREZ_REPO_SYNC_ENABLED`) and AI extraction (`PROREZ_REPO_AI_ENABLED`) remain opt-in/inactive, and historical reports indicate 0 linked production repositories `[V][R]`.
3. **Dirty Working Tree Contains Major Uncommitted Features:** Both Cover Letter Studio CL2–CL4 (flag-gated, 0 DB migrations) and the Telegram technical-internship patch (migration `20270110000000` already applied to production `[R]`) are uncommitted on `main` `[V]`.
4. **Strict Separation of ATS/Qualification vs Generation:** Under Direct V2.1, `ats-context-v2.1` + `qualification-v3` runs **post-generation** during critique, not before generation. Scores are explicitly provisional and decoupled from file compatibility and keyword discoverability `[V]`.
5. **Strong Integrity & Safety Foundations:** Immutable `ResumeArtifact`/`CoverLetterArtifact` versions, DB-trigger-pinned submitted documents, PostgreSQL `SKIP LOCKED` worker leases with lease-loss abort and `DIRECT_URL` session advisory singleton lock, hardened Docker sandbox for M5, and fail-closed existing-repo protection on GitHub publication `[V]`.

---

## 3. Critical Production Blockers & Major Gaps (Resume Studio Priority)

- **P0 — Uncommitted Production Code & Migration Drift:** Migration `20270110000000_telegram_technical_internships` and CL2–CL4 code are uncommitted on `main` `[V]`.
- **P0 — Attribution Guard False Positives on Multi-Source Participle Bullets:** `"Designed … and building …"` is still falsely blocked by `lib/profile/attribution.ts` (Prod Smoke Backlog #1) `[V][R]`.
- **P0 — ParaGuardian & SOAR/ATCO Evidence Gaps:** ParaGuardian remains guard-blocked pending owner confirmation of sole software development/sample rates; ATCO/SOAR have open owner review items (`OWNER_REVIEW_SOAR_ATCO.md`) and CL-B's 7-op evidence reconciliation manifest (`f559438a03b4609d`) is not yet applied to production `[V][R]`.
- **P1 — Cover Letter CL-A Defects Still Live:** Production still runs CL-A (`PROREZ_LETTER_WRITER=v1`), which pre-filters 8–16 eligible accomplishments, falsely blocks role/employer wording, and uses raw board slugs (`gdmsi`, `Rivianvw`). CL-B fixes these offline but awaits live validation & rollout `[V]`.
- **P1 — Recommendation Oscillation & Partial Apply:** Reassessment does not remember accepted trade-offs (can suggest reverting a just-applied change), and Skills recommendations with 1 unsupported item are rejected whole `[V][R]`.
- **P1 — No Pre-Gen ATS Guidance & No Reserve-Bullet Fitting:** `PROREZ_INTEL_CORRECTIVE_PASSES=0` disables extra model calls, and compact single-bullet project formatting is not yet implemented in `render.ts` `[V]`.
- **P2 — Prisma Migration Hazard:** `prisma migrate dev` will silently overwrite 4 hand-written PG15 `ON DELETE SET NULL (col)` composite FKs in M16 `[V]`.

---

## 4. Immediate Resume Studio Priorities (Before Later Phases)

1. **Commit & reconcile working tree** (separate Telegram patch vs CL2–CL4 cleanly).
2. **Fix attribution guard participle clause parsing** + apply the 7-op ParaGuardian/ATCO evidence reconciliation manifest.
3. **Validate & roll out Cover Letter CL-B** (`PROREZ_LETTER_WRITER=v2`, `PROREZ_LETTER_REVIEW=v2`) + populate owner's Voice Profile.
4. **Add deterministic reserve-bullet page fitting & compact single-bullet project layout** in `render.ts`/`docx.ts` (0 extra model calls).
5. **Fix HM recommendation oscillation & partial Skills apply** so surgical edits converge cleanly.
6. **Connect & index owner's GitHub repositories via M16** so evidence stays fresh without manual uploads.

---

## 5. Key Decisions Required from the Owner

1. **Authorize committing** the live Telegram technical-internship patch and the offline CL2–CL4 implementation.
2. **Confirm ParaGuardian sole software developer status & ATCO/SOAR open items** so manifest `f559438a03b4609d` can be applied to production.
3. **Approve or defer the 9-call CL-B live validation run** (`41fbc7bb86609a7e`) and populate `letterPreferences.voiceProfile`.
4. **Run the read-only Kepler Communications SQL diagnostic** (`05_KEPLER_REGRESSION.md`) against Supabase to close the live production lineage gap (`[B]` in sandbox).
5. **Rotate the Supabase DB password** (open security item in `CONTEXT.md`).
