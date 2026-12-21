# Job discovery and boards

**Source (apps/web):**
- Board sync: `lib/boards/`, `lib/jobs/`.
- Discovery of new employers and boards: `lib/discovery/`, `lib/careers/`.
- ATS detection: `lib/jobs/` (`detectAtsPosting`).

**Status**
- `[V]` Live since M1–M4. Supported providers: Greenhouse, Lever, Ashby, SmartRecruiters and Workday, among others.
- Relevant jobs by ATS (2026-12-12): Greenhouse 38, Ashby 14, Lever 13, SmartRecruiters 7, Workday 2.

- `[I]` M22 LinkedIn (off, `PROREZ_LINKEDIN_DISCOVERY`): `lib/jobs/linkedin/` (parse, normalize, decide, search-urls, service), `/jobs/linkedin`, `scripts/linkedin/import-alerts.ts`; source `src-linkedin` never polled; Jobs filter "Discovery source". Report: `apps/web/docs/m22/WORKSTREAM_C_LINKEDIN.md`.

- `[V]` 2026-12-18 audit: 10/11 Workday boards blocked by a Cloudflare challenge (`bot_challenge`, retried daily, never bypassed). Over-budget Workday tenants use the Canada facet. Coverage reason codes: `lib/jobs/coverage/diagnose.ts`; benchmark: `scripts/linkedin/coverage-benchmark.ts`.

- `[V]` 2026-12-19: C16 fixes committed (`94e231c`). Adaptive source health (committed 2026-12-20, off, `PROREZ_SOURCE_GOVERNOR=workday`): `lib/ats/source-policy.ts` (pure rules), `lib/ats/source-governor.ts` (slot, budget, paced transport), hooked in `syncBoard`; dashboard `lib/monitoring/source-traffic.ts`. Report: `apps/web/docs/m22/ADAPTIVE_SOURCE_HEALTH.md`.

**Docs:** `apps/web/docs/ats-sync.md`, `discovery.md`, `career-sources.md`, `BOARD_RELIABILITY_AUDIT.md`.

**Commands:**
- `npm run discovery -- run|status|import`
- `npm run board-audit`

**Gotcha:** the board-reliability test has a known concurrency flake.
