# Master skills

**Source (apps/web):** `lib/skills/` (`catalog.ts` taxonomy and aliases, `service.ts`, `windows-os.ts` for the Windows false-positive guard), `app/skills/`.

**Status**
- `[V]` Deterministic: no AI calls. The Astra plan does not change this.
- Skills on a résumé must be supported by evidence. Résumé skills ranking: `rankSkills` and `reviseSkills` in `lib/intelligence/`.

**Docs:** `docs/context-audit/08_ANALYTICS_AND_MASTER_SKILLS.md` (`[R]`, 2026-12-10).

**Tests:** `lib/skills/*.test.ts`.
