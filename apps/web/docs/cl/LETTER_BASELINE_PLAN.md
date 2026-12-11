# Cover Letter Studio — baseline plan (existing writer)

Approval hash **`8ec81433678a7866`** · implementation fingerprint `64cb66c2e45ba6a6` (git 1a2a326 + working tree) · gpt-6.2-sol, medium effort.

Writer: `letter-generate-v1` + `cover-letter-writer` skill, unchanged. Options: tone formal, length standard (250–350 words), no instructions (the UI defaults).
Evidence: the cross-role expanded-eligibility snapshot (`21fd17fbf799a2bc3eaaafcd99aed6741fd0fbae901f39f6c29a495496e46841`, 64 eligible accomplishments). The existing writer receives only its `evidencePack` selection; "units in request" counts what it actually saw.
Résumés: the accepted Direct V2.1 documents from the cross-role run, unchanged and not regenerated.

| Call | Posting | Request hash | Est. input | Units in request | Cap in / out |
|---|---|---|---:|---:|---:|
| cl_base_affirm | Affirm — Software Engineer I, Backend | `437ca31c5ad7fa45effc6aa6e94a7d25ee9a2ed51d54357c613fd3db90b3dcd1` | 23,735 | 56 | 30,000 / 10,000 |
| cl_base_embedded | gdmsi — Junior – Intermediate Embedded Software Developer | `83d2f885532e5bebe8e89a2134c9273447af2f204edc8696d0a60b54ed7e2bb5` | 24,748 | 48 | 30,000 / 10,000 |
| cl_base_mldata | Rivianvw — Data Engineering Intern - AI & Analytics (May - December 2027) | `941b5790b977560e1eaad5928fc1a60f1866ff104077a15ac929fbd7aede2f4e` | 25,472 | 52 | 30,000 / 10,000 |

- Ceilings: 3 attempts, 90,000 input, 30,000 output (reasoning included). Expected ≈ 65,820 input after calibration, 18,000 output reserved.
- One attempt per call; no retry, repair, fallback or review call. Any refusal or failure stops that posting only; nothing is re-sent.
- Pre-send checks: the run recomputes every request and refuses to send one whose hash differs from this plan; the approval hash must match.
- Saved per posting (git-ignored `docs/m16/m16j/private/affirm/letters/<run>/`): exact request, raw response (sha256), letter content, rendered PDF, fact-guard and letter checks, word count, measured pages, motivation questions, token usage, latency.
- Input checks: snapshot and eligible evidence match the cross-role run.

Command (only after approval), from `apps/web`:
`PROREZ_STUDIO_FALLBACK=none PROREZ_LETTER_APPROVED=8ec81433678a7866 node node_modules/tsx/dist/cli.mjs scripts/letter-baseline.ts run`
