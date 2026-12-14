# Roadmap

The owner's priorities, in order. The active milestone is in `milestones/ACTIVE.md`.

1. **M20.1 Infrastructure — Supabase Egress Optimization & Local-First Read Cache (Highest Priority, active).** Further M20 auto-apply feature development is paused until egress is stabilized. Sequencing: **Phase 0** emergency polling fixes (`6948b14`, `[V]` live) → **Phase 1 (M20.1F)** adaptive worker backoff, selective projections, batched ATS touches (`[V]` offline on `feat/m20.1-egress-optimization`) → **Phase 2 (M20.1C/D/E)** `node:sqlite` WAL local read cache, domain-revision + corrected `(txid, seq)` sync protocol, `DIRECT_URL` `LISTEN/NOTIFY` wake-up (`[V]` Evidence foundation offline, default off). See `apps/web/docs/m20-1/M20_1_AUDIT_AND_PLAN.md`.
2. **Reliable documents.** Résumé and cover-letter generation, editing and critique. Done through M17–M18; the work now continues as template-aware composition (see `modules/resume-studio.md`).
3. **Evidence.** GitHub evidence and skills intelligence (M16, live). LinkedIn integration is optional and not started.
4. **Applying.** Quick Apply (M19, live), Autofill and Answer Bank (M20, paused during M20.1), then Gmail correlation (M21, not started).
5. Dashboard, recommendations and Project Builder improvements. The Project Generator will close recurring qualification gaps with completed, verified projects.
6. Frontend overhaul (not started; no broad visual redesign before it).
7. Running on the owner's PC with private remote access (Tailscale Serve evaluation is part of M20D; nothing activated).
8. Future: more résumé templates through the template contract (none planned yet).
