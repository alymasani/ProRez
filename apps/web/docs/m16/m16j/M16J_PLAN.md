# SUPERSEDED (2026-12-06)

The earlier proposal (stages of 20 and 60 model calls, six jobs) was **not approved**. It is replaced by:

- `M16J0_REPORT.md`: offline verification on the owner's real master résumé (0 model calls).
- `M16J1_PLAN.md`: one job, four arms, 7 primary provider attempts (ceiling 10), exact call sequence and token estimate.

Kept from the proposal: the four-arm definition (see `lib/benchmark/m16j.ts` `ARM_DEFS`) and the rule that no live call happens without explicit approval.
