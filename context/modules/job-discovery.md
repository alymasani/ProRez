# Job discovery and boards

**Source (apps/web):**
- Board sync: `lib/boards/`, `lib/jobs/`.
- Discovery of new employers and boards: `lib/discovery/`, `lib/careers/`.
- ATS detection: `lib/jobs/` (`detectAtsPosting`).

**Status**
- `[V]` Live since M1–M4. Supported providers: Greenhouse, Lever, Ashby, SmartRecruiters and Workday, among others.
- Relevant jobs by ATS (2026-12-12): Greenhouse 38, Ashby 14, Lever 13, SmartRecruiters 7, Workday 2.

**Docs:** `apps/web/docs/ats-sync.md`, `discovery.md`, `career-sources.md`, `BOARD_RELIABILITY_AUDIT.md`.

**Commands:**
- `npm run discovery -- run|status|import`
- `npm run board-audit`

**Gotcha:** the board-reliability test has a known concurrency flake.
