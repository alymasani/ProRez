# M19 — Telegram Quick Apply: plan

Status 2026-12-11: local implementation complete behind `PROREZ_QUICK_APPLY` (default off). Not committed, not migrated in production, not live-tested.

## Goal
From a Telegram job alert: Quick Apply → tailored résumé (and optional cover letter) through the existing Resume Studio → existing critiques → review and approval of exact versions → employer link → owner-recorded submission. No new generator, prompts, bot, worker process or tracker.

## Sequence (from the milestone brief) and state
| # | Step | State |
|---|---|---|
| 1 | M18 release gate | Verified with findings; see M19_IMPLEMENTATION_REPORT §1 |
| 2 | Source inspection | Done (§2) |
| 3 | State + orchestration design | Done (M19_STATE_MACHINE, M19_ARCHITECTURE) |
| 4 | Callback authorization + idempotency | Done |
| 5 | Resume Studio integration | Done (shared request builders) |
| 6 | Progress + ready notifications | Done (one edited progress message + one ready notice) |
| 7 | Document export + secure delivery | Done (render-on-send, private chat, ownership re-check) |
| 8 | Approval + stale-version safeguards | Done (revision-bound, hash-pinned) |
| 9 | Employer handoff | Done (observed event, never a submission) |
| 10 | Tracking + manual submission | Done (existing `markSubmitted`) |
| 11 | Minimum web UI | Done (Studio panel) |
| 12 | Usage controls + telemetry | Done |
| 13 | Offline regression + integration tests | Done (unit 15, DB 13) |
| 14 | Feature-flagged release candidate | Ready locally; needs commit + owner authorization |
| 15 | Live acceptance | NOT run (needs authorization; M19_OWNER_ACTIONS) |
| 16 | M20 readiness | M20_HANDOFF.md |

## Out of scope (unchanged)
Form submission, Simplify automation, Answer Bank, Gmail/Gemini, recommendation overhaul, project generation, frontend redesign, parallel Studio lanes.
