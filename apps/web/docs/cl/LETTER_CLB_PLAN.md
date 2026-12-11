# Cover Letter Studio — CL-B comparison plan (not approved)

Approval hash **`41fbc7bb86609a7e`** · implementation fingerprint `af799a45bc89dbc7` (git 1a2a326 + working tree) · gpt-6.2-sol, medium effort.

**What is compared.** CL-A (preserved: `letter-generate-v1`, ranked `evidencePack`, run `2026-12-10T21-43-50-924Z`) against CL-B (`letter-generate-v2` + `cover-letter-writer-v2`, every eligible item, voice profile, display names). Same postings, same accepted Direct V2.1 résumés, same options (formal, standard). **The evidence differs** (owner-confirmed ATCO/ParaGuardian reconciliation, below), so this is a system comparison, not an isolated prompt experiment.

## Generation (3 calls, exact)
| Call | Posting | Request hash | Est. input | Units in request | Cap in / out |
|---|---|---|---:|---:|---:|
| clb_gen_affirm | Affirm | `0d9eaa6c5ed9442d1e362e7ddfab6ec81acc1da50d2c868e5acaa7e0c79e49e1` | 24,552 | 64 | 32,000 / 10,000 |
| clb_gen_embedded | gdmsi | `237d9690716f65006421aa2120b528020e0d0161d75bd07d653e24b66bc4ef9e` | 25,624 | 64 | 32,000 / 10,000 |
| clb_gen_mldata | Rivianvw | `d038b9a694383d9c375a6a33c3c95fe27eaafbdcac2de9f4390462a4af6b463c` | 26,149 | 64 | 32,000 / 10,000 |

## Critique (6 calls, one reviewer: `letter-review-v2`, same CL-B evidence for all six, neutral ids)
| Call | Letter | Request | Est. input | Cap in / out |
|---|---|---|---:|---:|
| clb_review_a_affirm (L1) | CL-A letter, Affirm | `869cad2a3d60f2d04da8c1f4ab73dfddfaedd653a77d699d74a09ed99d6134ac` | 24,750 | 34,000 / 10,000 |
| clb_review_a_embedded (L4) | CL-A letter, gdmsi | `f5e4584f3042495197a686e5f64ed0e6e22dd70e6c84ac7be813e23f63bd4160` | 25,723 | 34,000 / 10,000 |
| clb_review_a_mldata (L5) | CL-A letter, Rivianvw | `4cdc8c9348dcc00b4c2c7b0539026c8bd702f7f9adf7b3979abb105b1f616266` | 26,600 | 34,000 / 10,000 |
| clb_review_b_affirm (L2) | CL-B letter, Affirm | dynamic: system `d37d2a69b6dcb2fd`, ≤ 47,997 chars | ≤ 25,971 | 34,000 / 10,000 |
| clb_review_b_embedded (L3) | CL-B letter, gdmsi | dynamic: system `d37d2a69b6dcb2fd`, ≤ 50,867 chars | ≤ 26,944 | 34,000 / 10,000 |
| clb_review_b_mldata (L6) | CL-B letter, Rivianvw | dynamic: system `d37d2a69b6dcb2fd`, ≤ 53,453 chars | ≤ 27,820 | 34,000 / 10,000 |

- Ceilings: 9 attempts, 300,000 input, 90,000 output (reasoning included). Expected ≈ 208,378 input after calibration; 48,000 output reserved.
- Latency: about 7–15 minutes of model time.
- One attempt per call; no retry, repair or fallback. A generation failure skips that posting's CL-B critique; nothing is re-sent.
- Pre-send: every exact request is recomputed and refused if its hash differs; each CL-B critique request is refused if its system prompt hash differs or it exceeds its size bound.
- Evidence: CL-A eligible `21fd17fbf799a2bc3eaaafcd99aed6741fd0fbae901f39f6c29a495496e46841` (64 items); CL-B eligible `61eea5c7ab77f5dad6c185708eaf3bd5a5c9721abe368ace0ee97f2f88b805c8` (64 items). Differences:
  - structured detail changed: Implemented a FreeRTOS sensor-acquisition pipeline on an STM32H7 that synchronizes dual IMUs, dual b
  - structured detail changed: Designing a sensor-fusion pipeline that combines Madgwick attitude estimation, barometric data, and 
  - structured detail changed: Developing, with a capstone team, an embedded safety device for paragliders that will estimate altit
  - changed: “Re-engineered Power Automate workflows, cutting memory consumption from 2–3 GB t…” → “Redesigned Power Automate workflows as Power Platform Solutions built from single-responsibility child flows with recursive logic and OOP-like design patterns, …”
- Voice profile snapshot `8541330e1a7190a900117a73a165692bb28ff583b7117009ea3b0d939df515f2`: **empty** (no confirmed items). The owner's Voice Profile material is not stored anywhere yet; importing it changes the CL-B generation and critique hashes and this approval hash.

Command (only after approval), from `apps/web`:
`PROREZ_STUDIO_FALLBACK=none PROREZ_LETTER_CLB_APPROVED=41fbc7bb86609a7e node node_modules/tsx/dist/cli.mjs scripts/letter-cl-b.ts run`
