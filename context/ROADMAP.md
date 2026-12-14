# Roadmap

The owner's priorities, in order. The active milestone is in `milestones/ACTIVE.md`.

1. **M20.1 Infrastructure — Supabase Egress Optimization & Simplified Local-First Cache (Highest Priority, active).** Further M20 auto-apply feature development is paused until egress is stabilized. Sequencing: **Phase 0** (`6948b14`, `[V]` live) → **Phase 1 (M20.1F)** adaptive 60s event-driven worker backoff (`DIRECT_URL` `LISTEN/NOTIFY`), selective projections, batched ATS touches, egress monitor (`[V]` live; observe Supabase billing for 7 days) → **Phase 2** simplified single-writer `node:sqlite` Evidence cache backed by `sync_revisions(user_id, domain, rev)` (`[V]` offline, migration proposal ready, all cache flags OFF). SQLite activation is not a prerequisite for resuming M20 if Phase 0 + Phase 1 keep billed egress comfortably within budget. See `apps/web/docs/m20-1/M20_1_AUDIT_AND_PLAN.md`.
2. **Reliable documents.** Résumé and cover-letter generation, editing and critique. Done through M17–M18; the work now continues as template-aware composition (see `modules/resume-studio.md`).
3. **Evidence.** GitHub evidence and skills intelligence (M16, live). LinkedIn integration is optional and not started.
4. **Applying.** Quick Apply (M19, live), Autofill and Answer Bank (M20, paused during M20.1), then Gmail correlation (M21, not started).
5. Dashboard, recommendations and Project Builder improvements. The Project Generator will close recurring qualification gaps with completed, verified projects.
6. Frontend overhaul (not started; no broad visual redesign before it).
7. Running on the owner's PC with private remote access (Tailscale Serve evaluation is part of M20D; nothing activated).
8. Future: more résumé templates through the template contract (none planned yet).
