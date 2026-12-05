# Resume Intelligence 2.0 benchmark (2026-12-05)

Synthetic fixtures only. ATS and pages are deterministic (local parser + Chromium render). Hiring scores come from the same reviewer model for both systems: indicative, not an independent judgment.

| Posting | System | Model | Calls | ATS | Mandatory met | Pages | Blocking claims | Bullets | Hiring |
|---|---|---|---|---|---|---|---|---|---|
| bench-embedded-1 | legacy | gpt-6-luna | 1 | 81 | 2/3 | 1/1 | 0 | 10 | 76 |
| bench-embedded-1 | intel | gpt-6.2-sol (medium) | 1 | 81 | 2/3 | 1/1 | 1 | 8 | 77 |
| bench-backend-1 | legacy | gpt-6-luna | 1 | 78 | 2/2 | 1/1 | 0 | 10 | 73 |
| bench-backend-1 | intel | gpt-6.2-sol (medium) | 1 | 78 | 2/2 | 1/1 | 1 | 7 | 73 |
