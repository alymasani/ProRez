# 14 — Open Questions, Blockers & Security/Reliability Risks

## 1. Blockers Encountered During This Audit `[B]`

1. **Live Production Database Access (`[B]`):** Read-only Supabase queries could not execute inside the sandboxed environment (`EPERM` reading `D:\Side Projects\ProRez\prod-ca-2021.crt` outside the workspace + no outbound network). Aggregate production table counts (Section 9) and live Kepler Communications row lineage (Part H) remain `[B]`, with 2026-12-10 rollout figures cited as `[R]`.
2. **Kepler Communications Original PDFs (`[B]`):** Not present in the repository (`0` matches for `"Kepler"` in `apps/web/docs/`). Run the read-only SQL query in `05_KEPLER_REGRESSION.md` against `DIRECT_URL` to inspect live V1/V2 artifacts.
3. **Live Running Worker Inspection (`[B]`):** No `node`, `pwsh`, `docker`, or `python` processes were running on the host during this audit, so live in-memory worker build/protocol state could not be observed (only `.env.supabase.local` and source code were verified `[V]`).

---

## 2. Decisions Requiring Owner Input

1. **Git Working Tree Commit Strategy:** Approve splitting and committing the live Telegram technical-internship patch (`20270110000000`) and the offline Cover Letter CL2–CL4 implementation.
2. **ParaGuardian & ATCO/SOAR Evidence Confirmations:** Confirm ParaGuardian sole software developer scope & sample rates, plus ATCO/SOAR open items in `apps/web/docs/m17/OWNER_REVIEW_SOAR_ATCO.md`, to authorize applying manifest `f559438a03b4609d` to production.
3. **Cover Letter CL-B Validation & Voice Profile:** Populate `letterPreferences.voiceProfile` and authorize (or waive) the 9-call CL-B validation run (`41fbc7bb86609a7e`).
4. **M16 GitHub Repo Activation:** Decide which repositories to link first in production and whether to enable `PROREZ_REPO_SYNC_ENABLED=true`.
5. **Summary Suppression for Internships:** Confirm whether Direct V2.1 should explicitly suppress professional summaries for internship/co-op postings by default.

---

## 3. High-Risk Security & Reliability Issues `[V][R]`

1. **Unrotated Supabase DB Password (`CONTEXT.md:42` `[R]`):** Still listed as an open security item.
2. **Prisma Migration Hazard (`docs/m16/HANDOFF.md:29` `[V]`):** Running `prisma migrate dev` will silently reset 4 hand-written PG15 `ON DELETE SET NULL (col)` composite FKs to `NO ACTION`.
3. **Uncommitted Production Migration (`[V]`):** Migration `20270110000000_telegram_technical_internships` is applied in production `[R]` but untracked in git — any fresh clone or CI run will diverge from production schema.
4. **M5 Scanner Security Defects (`[R]`):** The Rivian–VW autonomous scanner passed 142 tests but failed independent security review; must not be published until repaired.
5. **Low Codex Prompt-Cache Hit Rate (`[R]`):** Ephemeral `codex exec` achieves only 5–7% cached tokens, increasing token usage on multi-call workflows (Gen + ATS + HM + Reassess ≈ 90k in / 25k out).
