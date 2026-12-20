# Job discovery and boards

**Source (apps/web):**
- Board sync: `lib/boards/`, `lib/jobs/`.
- Discovery of new employers and boards: `lib/discovery/`, `lib/careers/`.
- ATS detection: `lib/jobs/` (`detectAtsPosting`).

**Status**
- `[V]` Live since M1–M4. Supported providers: Greenhouse, Lever, Ashby, SmartRecruiters and Workday, among others.
- Relevant jobs by ATS (2026-12-12): Greenhouse 38, Ashby 14, Lever 13, SmartRecruiters 7, Workday 2.

- `[V]` 2026-12-19: C16 fixes committed (`94e231c`). Adaptive source health (committed 2026-12-20, off, `PROREZ_SOURCE_GOVERNOR=workday`): `lib/ats/source-policy.ts` (pure rules), `lib/ats/source-governor.ts` (slot, budget, paced transport), hooked in `syncBoard`; dashboard `lib/monitoring/source-traffic.ts`. Report: `apps/web/docs/m22/ADAPTIVE_SOURCE_HEALTH.md`.

**Docs:** `apps/web/docs/ats-sync.md`, `discovery.md`, `career-sources.md`, `BOARD_RELIABILITY_AUDIT.md`.

**Commands:**
- `npm run discovery -- run|status|import`
- `npm run board-audit`

**Gotcha:** the board-reliability test has a known concurrency flake.
