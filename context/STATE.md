# Current state

Last updated: 2026-12-21 · `origin/main` = `bb369af`: M22 + Stage 1–3 (ATS fixes, GitHub skill discovery, cover letter Stage 3) + Bridge API. **Production 2026-12-21:** backup + 5 migrations applied (28/28), worker restarted on `bb369af`, 12 owner-confirmed skills + Personal Intelligence saved, quality gate in `report` mode; every other new flag off. Rollout: `apps/web/docs/m22/ROLLOUT_2026-12-21.md`.

## Live in production (owner's PC + Supabase)
| Area | State | Reference |
|---|---|---|
| Résumé Studio (Direct V2.1, critique v3, structured evidence) | `[V]` live (unchanged) | `modules/resume-studio.md` |
| Cover letters CL-B | `[V]` live (unchanged) | `modules/cover-letters.md` |
| Quick Apply (M19) | `[V]` live | `modules/quick-apply.md` |
| Telegram Option B (panel v2, `PROREZ_TELEGRAM_PANEL=v2`) | `[V]` **active 2026-12-14** — single bot, in-place panel updates, silent routine updates/PDFs, narrow id-only coordinator projection (`4 B` idle pass), event-driven `prorez_wake` | `modules/quick-apply.md` |
| Writer and critic model | `[V]` `gpt-6.3-astra` (medium; ATS low) | `modules/ai-providers.md` |
| Attribution | `[V]` entries with every unit owner-confirmed are "units": personal wording allowed, sole-authorship wording blocked (`50f7815`) | `modules/evidence.md` |
| Composition v2.2 (`PROREZ_INTEL_COMPOSITION=structure-v2`, original writer prompt) | `[V]` active (`structure-pref-v2` off) | `modules/resume-studio.md` |
| Schema compatibility gate | `[V]` `schema_compat ok=true essential=ok optional=ok` on production with all 37 `project_ai_usage` columns declared | `apps/web/docs/DEPLOY_M20_TELEMETRY_MIGRATIONS.md` |
| Jake's résumé default | `[V]` new résumés use Jake's; existing drafts pinned (`6d095b2`) | `modules/resume-studio.md` |
| Production migrations | `[V]` **5 applied 2026-12-21** (`…autofill_field_mappings`, `…linkedin_source_enum`, `…linkedin_source`, `…source_health`, `…skill_discovery`) after `pg_dump` backup `prorez-pre-m22-20261221.dump` (18.4 MB, restore verified) and a rehearsal on the restored copy; 28/28 up to date. RLS hardening `20270203000000_rls_new_tables` prepared, **not applied** `[PEND]` | `apps/web/docs/m22/ROLLOUT_2026-12-21.md` |
| AI usage telemetry | `[V]` live (`project_ai_usage` has 37 columns + 2 partial indexes, restored in `schema.prisma` `1221242`; `recordAiUsage` keeps base row vs best-effort telemetry separation) | `modules/analytics.md` |
| M20.1 Supabase egress optimizations & monitoring | `[V]` live (`6948b14`..`b77faef`) — `DIRECT_URL` `LISTEN prorez_wake`, 60s event-driven idle fallback, `PROREZ_DB_DIAGNOSTICS=true`, `PROREZ_EGRESS_ALERTS_ENABLED=true` (67/100/167 MB thresholds); app estimate `747,703 B` / `1,030` queries (`498` idle, `0` evidence) on `2026-12-15` UTC (`highestTierSent=ok`); **7-day Supabase billing observation ongoing (non-blocking)** | `apps/web/docs/m20-1/M20_1_AUDIT_AND_PLAN.md` |
| Worker & web | `[V]` exactly one `worker:cloud` (`pid 29336`, started `2026-12-15T06:17:21Z`, `pg_wakeup_connected channel=prorez_wake`, `schema_compat ok=true`) and `web:cloud` (`http://127.0.0.1:3000`) | `modules/deployment.md` |
| M20 Autofill extension & pairing | `[V]` **paired 2026-12-15** — `PROREZ_EXTENSION_IDS=bckkegajekbejppafailgbclppmfmbnl` active in `.env.supabase.local`, `quickApply.notifyBlockers=true` enabled, extension built against `http://127.0.0.1:3000`, device `467179a4-ae2a-4fe2-8f1f-8cff07a4004a` active | `apps/web/docs/m20/M20_STAGE2_PROPOSAL.md` |
| M21 Application Profile (`/settings/profile`) | `[V]` **live 2026-12-15** — row-locked atomic JSONB merge in `master_resumes.letter_preferences` (independent of `voiceProfile`); explicit legal/preferred names (never inferred); no student-org `currentEmployer` inference; province/state + canonical referral-source + scoped employer-history matching; 3-tier coverage metrics (`resolved`/`executable`/`verifiedFills`) | `apps/web/docs/m21/M21_AUTOFILL_COVERAGE_ANALYSIS.md` |
| Cover letter Voice Profile v2.0 + Writer/Critique v3.1 (Resume Studio **FROZEN**) | `[V]` **LIVE 2026-12-15** — `PROREZ_LETTER_WRITER=v3`, `PROREZ_LETTER_REVIEW=v3`, `PROREZ_EMPLOYER_INTELLIGENCE=off` active on web + single worker; **Resume Studio frozen** for this milestone (reopen only on genuine defect, factual failure, or real application evidence); compliant Employer Intelligence alternatives deferred | `apps/web/docs/cl/COVER_LETTER_AUTHENTICITY_AUDIT.md` |
| Capital One placeholder validator fix & Telegram error reporting | `[V]` **2026-12-15** — fixed `ats.ts` `\bto confirm\b` false positive (`ATS_SCHEMA_VERSION=2`); **live retry verified**: Capital One (`4d7c907d`) recovered saved response `b64904fb` with **`0` résumé generation calls** (7.6 s) and completed to `review_ready` | `apps/web/lib/studio/ats.ts` |
| Deterministic résumé presentation enforcement | `[V]` **2026-12-15** — `applyResumePresentationRules` wired into `assembleFreshResume`, `runFreshGeneration`, `tasks.ts`, `studio/service.ts` (`applyProposal`), and `intelligence/service.ts` (`applyResumeRecommendationsAction`): enforces `Education → Experience → Projects → Technical Skills`, inline `Dean's List`, co-op bullet removal (retained in Master Profile), AWS cert under `Technical Skills → Certifications`, adaptive placement preserved | `apps/web/lib/studio/presentation.ts` |

## Committed, off by default
| Item | State | Reference |
|---|---|---|
| M20E resumable applications & dashboard queue | `[V]` offline + `/applications` Queue tab (`c844a34`); ready for live Stage 2 observation | `apps/web/docs/m20/M20_EMPLOYER_AUTH_AND_RESUME.md` §7 |
| M21 Authorized Quick Apply foundation, adapters & Chrome dispatcher | `[V]` offline behind disabled flags (`PROREZ_M21_AUTHORIZED_APPLY`, `PROREZ_M21_AUTO_SUBMIT`, `PROREZ_M21_AUTO_SUBMIT_PROVIDERS` OFF); preflight, complete snapshot, approval-bound single-use authorization, web + Telegram v2 binary review (with exact proposed answers & consents), provider-specific enablement (Greenhouse first), Greenhouse/Ashby/Lever(human-assisted) adapters, paired-extension execution queue (`/api/extension/m21/{pending,claim,complete}`, idempotent completion, 0 DB queries when OFF), non-disruptive Chrome MV3 `chrome.alarms` background dispatcher (`active: false` tabs, adaptive 1m→5m backoff, ~`72 KB/day` enabled idle egress), auto PDF prep (`pdf-prep.ts`); verified via connected E2E DB (`9/9`) & Chromium extension E2E (`10/10`) | `apps/web/docs/m21/M21_FOUNDATION.md` |
| Autofill resolver v2 + M22 hardening | `[V]` offline, **committed**, OFF (`PROREZ_AUTOFILL_RESOLVER=v2`, `PROREZ_AUTOFILL_AI_FALLBACK=on`, `PROREZ_AUTOFILL_WORK_AUTH=on` unset). Mapping confirmation bound to the owner-approved M21 package (read-back = execution evidence only); scoped/qualified/versioned mappings; `/settings/mappings`; Application Profile adds relocation ability, internship, graduation, arrangements, staleness; work auth per-country opt-in. Benchmark 179 synthetic cases: 160 correct, 0 wrong. v1 rule fixes + M21 snapshot fix take effect on commit. Migration `20270130000000_autofill_field_mappings` **not applied** `[PEND]` | `apps/web/docs/m22/WORKSTREAM_A_AUTOFILL.md` |
| Cover Letter v4 + Personal Intelligence + reference template | `[V]` committed, OFF (`PROREZ_LETTER_WRITER=v4`, `PROREZ_LETTER_REVIEW=v4`, `PROREZ_LETTER_TEMPLATE=reference`; prod stays v3). **Profile saved to production 2026-12-21** (27 items); v3 prompt verified byte-identical. Reduced v3-vs-v4 benchmark planned: 12 calls, ≈233k in / ≈37k out `[PEND]` | `apps/web/docs/m22/WORKSTREAM_B_COVER_LETTERS.md`, rollout §6 |
| LinkedIn discovery (owner alerts + paste) | `[V]` offline, **committed**, OFF (`PROREZ_LINKEDIN_DISCOVERY`). No scraping or API; alert emails / pasted links → canonical jobs with `SourceObservation` provenance, cross-source attach/review, application method. Migrations `20270131000000_linkedin_source_enum`, `20270131000001_linkedin_source` **not applied** `[PEND]`; parser not calibrated on a real alert | `apps/web/docs/m22/WORKSTREAM_C_LINKEDIN.md` |
| ATS discovery fixes (C16) | `[V]` **committed `94e231c`** (2026-12-19), active after the next worker restart (no flag): `bot_challenge` code (daily retry; never bypassed), Workday Canada-facet listing (Capital One listing 161 → 5 requests), title-first detail priority (Workday and hosted). **Finding:** 10/11 Workday boards challenged by Cloudflare since 2026-12-06 | `apps/web/docs/m22/WORKSTREAM_C_LINKEDIN.md` §C16 |
| Coverage diagnosis (C17–C22) | `[V]` offline, **committed** with the LinkedIn work: reason codes, career-site proposals from LinkedIn → ATS links, recall benchmark script (no reference sample yet) | `apps/web/docs/m22/WORKSTREAM_C_LINKEDIN.md` §C16 |
| Adaptive source health & traffic policy (Workday) | `[V]` offline, **committed** (2026-12-20), OFF (`PROREZ_SOURCE_GOVERNOR=workday` unset). HEALTHY/DEGRADED/BLOCKED (72 h cooldown, doubling)/RECOVERING/MANUAL_ONLY; 2 staggered syncs/day; 1 sync at a time across processes; ≥1 s between requests; 600 requests/UTC day incl. retries and manual syncs; dashboard "Traffic-managed sources". Migration `20270201000000_source_health` **not applied** `[PEND]`. Projected Workday traffic ≤ ~50/day now (was ~645 counted/day) | `apps/web/docs/m22/ADAPTIVE_SOURCE_HEALTH.md` |
| Résumé quality gate (ATS QC layer) | `[V]` **live in `report` mode 2026-12-21** (`PROREZ_RESUME_QUALITY_GATE=report` in `.env.worker.local`; 0 extra calls). 75/80 on deterministic ATS; qualification match and utilization separate. `optimize` waits for the approved HM benchmark `[PEND]` | `apps/web/docs/m22/ATS_FIXES_REPORT.md` |
| GitHub skill discovery (Stage 2) | `[V]` committed, OFF (`PROREZ_SKILL_DISCOVERY`); migration applied. Inventory v5: competency / dependency / tooling + derived competencies (107 competencies, 16 owner questions). Seed + schedule prepared (`--seed-from-file`) `[PEND]` | `apps/web/docs/m22/GITHUB_SKILL_DISCOVERY.md`, rollout §4–5 |
| Bridge API (external extension → packages) | `[V]` committed, OFF (`PROREZ_BRIDGE_API=on` + `PROREZ_BRIDGE_EXTENSION_IDS`). Scoped tokens, idempotent job/package, stale approvals refused on download (409), revocation tested; 14 DB + 6 unit tests | `apps/web/docs/m22/BRIDGE_API.md` |
| M20.1 Single-Writer SQLite & `sync_revisions` | `[V]` deferred / OFF (`PROREZ_LOCAL_CACHE_ENABLED=false`, `PROREZ_PDF_CACHE_ENABLED=false`); `SYNC_REVISIONS_MIGRATION_PROPOSAL.sql` and `board_sync_runs` cleanup deferred unless 7-day billing telemetry justifies | `apps/web/docs/m20-1/SYNC_REVISIONS_MIGRATION_PROPOSAL.sql` |
| Structure prompt `structure-pref-v2` | `[D]` kept off | `apps/web/docs/benchmarks/composition-v2.1-2026-12-13.md` |

## Commits 2026-12-14 (latest)
`748178f` close private `pg.Pool` on `$disconnect()` (fixes `reset-e2e-db` hang) · `48d7c18` Telegram `quickApply.notifyBlockers` with persistent dedup + recorder tests · `b904e3f` M21 security race hardening + Affirm Stage 2 live review (+ context handoff commit). Earlier today: `6187651` context · `9e1e7d8` M21 foundation · `c844a34` M20 D11 + M20E queue · `6b4e860` Telegram v2 narrow projection · `1221242` restore telemetry Prisma cols · `b77faef` M20.1 closure.

## Pending owner approval `[B]`
- Live M20 Stage 2 (`apps/web/docs/m20/M20_STAGE2_PROPOSAL.md`, all 3 postings verified OPEN `HTTP 200`):
  1. **Affirm (Greenhouse, `resume_only` Option A):** posting verified **genuinely open** (`boards-api` + HTML form `200`, 19 questions / 11 required); package `6e01b91c` and Résumé **v6** (`res-525368eb`, Jake's) approved, and **PDF automatically prepared & SHA-256 verified** (`versionId: c8123bce`, `pdfSha256: bce9e2c1...`, 1 page, `64,780 B`); ready for explicit owner disclosure approval before live fill/attach (never submit).
  2. **Ashby (Feathery) & Lever (EQ Bank):** prepare/approve packages and authorize one provider at a time after Affirm.
- M21 live submission adapters & activation (`PROREZ_M21_AUTHORIZED_APPLY`, `PROREZ_M21_AUTO_SUBMIT`): remains strictly OFF until Stage 2 succeeds and separate security review + owner approval are granted.
- Deferred M20.1 infrastructure (only if 7-day Supabase billing justifies): `SYNC_REVISIONS_MIGRATION_PROPOSAL.sql`, `PROREZ_LOCAL_CACHE_ENABLED`, `PROREZ_PDF_CACHE_ENABLED`, `board_sync_runs` cleanup.
- **M22 gates** (rollout `apps/web/docs/m22/ROLLOUT_2026-12-21.md` §7; done: commit, backup, migrations, profile, owner skills, gate report mode): apply RLS hardening `20270203000000_rls_new_tables` → resolver v2 (AI off) Stage 1 → approved benchmarks (autofill AI ~2 calls; letters v3 vs v4 **12 calls, ≈233k in / ≈37k out**, `PROREZ_LETTER_V4_BENCH_APPROVED`) → letter template/v4 → skill discovery seed + flag → 16 remaining skill questions and the evidence proposals → bulk repository analysis / rescoring (held) → LinkedIn alerts.
- Optional: CL-B ParaGuardian evidence reconciliation; Workday sign-in read-only observation (M20E §6.5).

## Tests (latest runs: 2026-12-21, before commit `bb369af` + rollout)
| Suite | Result |
|---|---|
| `tsc --noEmit` | clean |
| `npm run lint` | 0 errors, 10 warnings (pre-existing scripts) |
| Unit (`vitest run`) | **136 files, 1,808 / 1,808** (composition determinism test given its own 20 s budget; engine unchanged) |
| DB (`npm run test:db`) | **48 files, 425 passed, 5 skipped (pre-existing), 0 failed** |
| Extension e2e | **10 passed, 1 skipped (m21-dispatcher), 0 failed** |
| Stage 1 e2e | 11 / 11 (earlier 2026-12-21; autofill unchanged since) |
| Render e2e | **3 / 3** |
| Isolated build (`PROREZ_NEXT_DIST_DIR=.next-buildcheck`) | exit 0 |

## Next
1. **Owner-gated:** M20 live Stage 2 fill-and-attach validation on the 3 proposed Wave 1 applications (`M20_STAGE2_PROPOSAL.md`).
2. **M21 continuation:** Build owner-facing complete-application snapshot review UI and live read-only preflight wiring on top of `lib/quick-apply/m21/`, keeping automatic submission disabled until separately approved.
3. **Ongoing operational validation (non-blocking):** 7-day Supabase billed egress observation.
