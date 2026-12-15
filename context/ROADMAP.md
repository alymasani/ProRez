# Roadmap

The owner's priorities, in order. The active milestone is in `milestones/ACTIVE.md`.

1. **Applying — M20 Autofill (production migrated, live Stage 2 proposal ready) & M21 Authorized Quick Apply (foundation implemented offline behind disabled flags), followed by Gmail correlation.** M20.1 egress monitoring continues in parallel (non-blocking) while M20 live Stage 2 and M21 move forward.
2. **M20.1 Infrastructure — Supabase Egress Optimization (`[V]` complete; 7-day billing observation ongoing, non-blocking).** Phase 0 (`6948b14`), Phase 1 (`beaa561`), 60s event-driven worker fallback (`DIRECT_URL` `LISTEN/NOTIFY`), and egress monitoring (`PROREZ_DB_DIAGNOSTICS=true`, `PROREZ_EGRESS_ALERTS_ENABLED=true`) are live. Optional single-writer SQLite/PDF cache activation, `sync_revisions` migration, and `board_sync_runs` cleanup remain deferred unless measured billing requires them. See `apps/web/docs/m20-1/M20_1_AUDIT_AND_PLAN.md`.
3. **Reliable documents.** Résumé and cover-letter generation, editing and critique. Done through M17–M18; the work now continues as template-aware composition (see `modules/resume-studio.md`).
4. **Evidence.** GitHub evidence and skills intelligence (M16, live). LinkedIn integration is optional and not started.
5. Dashboard, recommendations and Project Builder improvements. The Project Generator will close recurring qualification gaps with completed, verified projects.
6. Frontend overhaul (not started; no broad visual redesign before it).
7. Running on the owner's PC with private remote access (Tailscale Serve evaluation is part of M20D; nothing activated).
8. Future: more résumé templates through the template contract (none planned yet).
