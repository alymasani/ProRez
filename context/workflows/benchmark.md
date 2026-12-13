# Workflow: benchmarks and live model calls

1. Try offline first: replay journaled raw responses, or recompose saved content with 0 calls. Say what an offline run cannot show (for example, a changed prompt).
2. Before any live call, write a plan: postings, arms, number of calls, token ceilings and the model with its effort. Ask the owner unless that exact run is already authorized.
3. Use synthetic or approved frozen inputs. Private inputs and outputs go only in git-ignored folders (`benchmarks/*/inputs|results|…`, `apps/web/docs/**/private/`).
4. Record the actual calls, input and output tokens, duration and failures. Use `lib/telemetry/ai-usage.ts` (JSONL sink) when possible.
5. Write results in `apps/web/docs/benchmarks/<name>-<date>.md`. Keep numbers you measured separate from claims you are guessing at.
6. Don't run other Codex work during a measurement window.
