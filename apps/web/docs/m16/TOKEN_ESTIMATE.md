# Estimated vs actual input tokens (pilot investigation, no model call)

Source: `docs/m16/pilot/runs/attempts-2026-12-06T09-53-30-526Z.json` (3 live calls) and the preflight estimate (`chars / 4`, `lib/repo-ai/payload.ts` `estimateTokens`).

| Call | Prompt chars | Estimated | Actual (Codex CLI) | Actual / estimate |
|---|---|---|---|---|
| overview | 14,429 | 3,608 | 14,543 | 4.0x |
| composition-optimization | 54,676 | 13,669 | 28,206 | 2.1x |
| ai-provider-infrastructure | 60,552 | 15,138 | 30,094 | 2.0x |
| total | 129,657 | 32,415 | 72,843 | 2.2x |

Two effects, solved exactly from two of the three measurements (the third checks the fit to within 0.4%):

1. **Fixed overhead of about 9,700 input tokens per call.** The Codex CLI adds its own instructions and tool/schema scaffolding even with every tool feature disabled; the overview call (3.6k estimated, 14.5k measured) shows it. It is not in `chars / 4`.
2. **Source code tokenises at about 2.95 characters per token**, not 4 (identifiers, punctuation, indentation).

Model: `input ~= 9,700 + chars / 2.95`. Predicted vs measured: 14,591 / 14,543, 28,236 / 28,206, 30,226 / 30,094.

Consequences:
- The pilot stayed inside the 80,000 input cap (72,843, 91%) only because the approved payload was small. `BudgetMeter` checks `chars / 4` per call, so for Codex it would have admitted roughly 2.2x more real input than the cap allows. The cap was respected by the 3-call plan, not by the meter.
- Cached input was 0 on all three calls (fresh `--ephemeral` sessions), so no discount applies.
- Output + reasoning averaged 3,886 tokens per call; reasoning was 264 of 11,658 (2%) at Medium, so output size, not reasoning, drives output cost.

Proposed (NOT applied; the estimator is shared and changes budgeting behaviour): a per-provider estimator, `codex: 9,700 + chars / 2.95`, kept as a conservative upper bound for caps; a second calibration run is not needed (the fit is already within 0.5% on all three points). Do not re-tune from three observations of one model: re-measure when M16J runs produce more.
