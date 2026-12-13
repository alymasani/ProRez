# M20 proof-of-concept results (offline, synthetic)

Harness: `scripts/m20/poc/poc.mts` with `react-fixture.tsx`. It used Chromium via Playwright, a persistent context, headless, and a throwaway MV3 extension. Raw output is in `poc-run.json`, with extension IDs redacted. Run on Windows 11 on 2026-12-11. **All 10 experiments passed.** The failures and surprises are listed because they changed the design.

| # | Experiment | Result |
|---|---|---|
| E1 | MV3 unpacked extension loads | Pass. SW registered |
| E2 | SW to local backend | Pass. **Surprise:** GET carries no `Origin`, POST carries `Origin: chrome-extension://<id>`. Cookies for 127.0.0.1 are sent by default. Hence POST-only API, `credentials: "omit"` and Bearer auth |
| E3 | Native setter on React text/textarea | Pass. React state equals the DOM, including multi-line text |
| E4 | Radio, checkbox, select, custom combobox | Select pass. **Radio via the `checked` setter failed** (DOM checked, React state `""`). Radio and checkbox via `click()` pass. Combobox via open, type, exact option pass |
| E5 | Field that appears dynamically | Pass. The debounced observer sees it and a rescan picks it up |
| E6 | 1.5 MB PDF attach through chunks | Pass. 6 chunks of 256 KiB, 155–167 ms, SHA-256 equal at the receiver, React saw `Synthetic_Resume.pdf:1500000:application/pdf`. A corrupted chunk was refused ("hash mismatch"). **First attempt failed:** decoding concatenated base64 chunks with one `atob` is invalid, so each chunk is now decoded separately |
| E7 | Messaging serialization | **Verified JSON-only.** `Uint8Array` becomes an object with numeric keys. `ArrayBuffer`, `Blob` and `Map` become `{}`. `Date` becomes a string. The sender URL, frame and tab are reported correctly to the SW |
| E8 | SW suspension and recovery | Pass. CDP `ServiceWorker.stopAllWorkers`, then a new boot id. `storage.session` survived and in-memory globals were lost. **Harness issue:** the old Playwright Worker handle hangs, so the test wakes the SW from the page |
| E9 | Playwright persistent-context extension testing | Pass (Chromium channel, headless) |
| E10 | Prevent unintended submission | Pass. Guarded fill: 0 submits (1 blocked). Unguarded control: 1 submit |

Not tested (needs authorization or other browsers): live employer forms, Edge and branded Chrome, real upload acceptance signals from ATS servers, and closed shadow roots.
