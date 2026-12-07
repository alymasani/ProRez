# Direct-generation experiment (arm C): plan (prepared; NOT run)

**Plan hash:** `5d875e0489ae8bc3` · implementation `8bc99d19fb04ceff` on HEAD `11a7b45` plus uncommitted changes

Checks: pass.

| Item | Value |
|---|---|
| Pathway | existing M14B `runFreshGeneration` (one complete-document call), unchanged except two benchmark switches |
| Job | Software Engineer I, Backend at Affirm (`8093343a`), full posting in the prompt |
| Evidence | arm C (M16 structured projection), `3524ed30d296`, same as B, restricted to B's eligibility policy: 41 eligible accomplishments in 10 entries (B retrieved 40 of the same 41) |
| Switches | whole eligible record (no 7-project / 55-accomplishment cap); no code-ranked evidence plan or relevance labels; no ATS interpretation call |
| Request | 35,838 chars, est. 21,849 input tokens (M14B defaults on the same evidence: 37,852 chars, est. 22,532) |
| Model | codex gpt-6.2-sol medium; 1 attempt; repair, corrective passes, retries, fallback off |
| Ceilings | 1 attempt, 30,000 input, 10,000 output incl. reasoning (reserve 7,000) |
| After the call (code only) | alias and source validation, fact guard, render, deterministic fit (drop the model's lowest-priority bullet if over one page) |
| Template / page | classic / 1 page (same as B) |
| Request hash | `a82e6fe3789ab29e` |
