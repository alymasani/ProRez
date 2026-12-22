# Master skills

**Source (apps/web):** `lib/skills/` (`catalog.ts` taxonomy and aliases, `service.ts`, `windows-os.ts` for the Windows false-positive guard), `app/skills/`.

**Status**
- `[V]` Deterministic: no AI calls. The Astra plan does not change this.
- Skills on a résumé must be supported by evidence. Résumé skills ranking: `rankSkills` and `reviseSkills` in `lib/intelligence/`.

**Docs:** `docs/context-audit/08_ANALYTICS_AND_MASTER_SKILLS.md` (`[R]`, 2026-12-10).

- `[V]` 2026-12-21 taxonomy fixes (`lib/ats/taxonomy.ts`, uncommitted): part-number patterns (STM32…, Cortex-M…); new concepts (real-time systems, microcontrollers, BLE, comm protocols, pub/sub, event-driven, IaC, Ansible, k3s, version control, programming language, code review, software validation, data replay, AI-assisted dev); `SATISFIES` = hierarchical, `TRANSFERS` = transferable only (0.5, never a match). Tests `lib/ats/taxonomy-audit.test.ts`. Recurring-gap data shape: `apps/web/docs/m22/ATS_SCORING_AUDIT.md` §5.

- `[V]` 2026-12-21 **GitHub skill discovery** (`lib/skill-discovery/`, uncommitted, off): `signals.ts` (path/manifest/import/Terraform rules → taxonomy ids; unknown tech kept as `tech:<name>`), `scan.ts` (per-repo budgeted scan, incremental by `pushed_at`/head/blob sha), `inventory.ts` (discovery, involvement, proficiency, confidence, eligibility; proposals), `store.ts` (private file or `repository_skill_scans`/`skill_inventories`), `worker.ts` (`PROREZ_SKILL_DISCOVERY=github`, 24 h timer), CLI `scripts/skills/github-discovery.ts`. Report `apps/web/docs/m22/GITHUB_SKILL_DISCOVERY.md`. Jenkins/GitHub Actions/Ansible/pytest are taxonomy concepts but not catalogue skills (owner decision before adding: changes recommendation vocabulary).

**Tests:** `lib/skills/*.test.ts`, `lib/skill-discovery/skill-discovery.test.ts`, `tests/db/skill-discovery.db.test.ts`.
- `[V]` 2026-12-21 rollout: **12 owner-confirmed skills** in production (`user_skills` user_confirmed + `skill_evidence`; `scripts/skills/owner-confirmed.ts`, private manifest). Catalogue supplement `catalogSupplement` in `lib/skills/catalog.ts` (DB seeding only; **not** read by composition scoring). Inventory v5 classification `lib/skill-discovery/classify.ts`: competency / dependency / tooling, alias merge, derived competencies (SATISFIES ≥ 0.85). `docs/m22/ROLLOUT_2026-12-21.md` §3–5.
