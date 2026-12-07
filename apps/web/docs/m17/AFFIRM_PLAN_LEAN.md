# Lean writer experiment: plan (0 model calls so far)

**Plan hash:** `85c4ba30e5e0de37` · implementation `97c2eb791cd6df0f` on HEAD `a8603bd` plus uncommitted changes

Checks: pass.

| Item | Value |
|---|---|
| Job | Software Engineer I, Backend at Affirm (`8093343a`, same as run 2) |
| Evidence | arm C, `3524ed30d296` (same as run 2) |
| Interpretation | run-2 `ats-context.json` (`179d5bf8c351`), reused, no ATS call |
| Retrieved units | 40, in run 2's order |
| Evidence prompt | byte-identical to run 2 (sha `e9a7b3ea2d6b4f6b`); full-contract request reproduces run 2's journal hash `11dc1dc06a04`: yes |
| System text | 3500 → 3689 chars; only the rating-format line changes, plus one output-key line |
| Output contract | `m15-writer-lean-v1/writer-out-lean-v1`: {c:[{s,v,a,t,r:[5 ints]}]}, no reasons |
| Model | codex gpt-6.2-sol medium; 1 attempt; repair, retries, fallback, critique off |
| Input tokens (est.) | 19,184 (run 2 measured 17,330 for 27,788 chars); ceiling 20,000 |
| Output tokens incl. reasoning | reserve 3,000; ceiling 6,000 (Codex CLI cannot cap output: enforced before the call by reservation, verified after) |
| Scoring | lean and full reference both under score-m15-v3.1 and score-m15-v3 |
