# M20 research decisions

The Gemini Deep Research report is treated as **external claims**. This table shows which claims were checked locally and what we decided. "Verified" means a local experiment or source reading on 2026-12-11/12 (see `M20_POC_RESULTS.md`).

| Question | External claim | Local verification | Decision |
|---|---|---|---|
| Extension platform | Chromium MV3 extension with a side panel | E1, E9: an unpacked MV3 extension loads in Playwright's persistent context (Chromium, headless) | MV3, side panel, Chrome ≥ 116 |
| Binary over runtime messaging | Avoid sending binary data | **Verified, stronger than claimed.** `Uint8Array` arrives as `{0:..,1:..}`. `ArrayBuffer`, `Blob` and `Map` arrive as `{}`. `Date` arrives as a string | Base64 chunks of 192 KiB, each chunk decoded separately, SHA-256 checked in the page before attaching. 5 MB cap |
| React-controlled inputs | Native value setter plus input/change events | Verified for text and textarea (E3) | Use it. No React internals |
| Radios and checkboxes | Same as text | **Verified false.** Setting `checked` changes the DOM but not React state (E4). `click()` updates both | Radios and checkboxes use `click()`. The result is judged by the actual `checked` state after re-render |
| File attach | File plus DataTransfer works | Verified: React saw the file, hash matched (E6). A corrupted transfer was refused | Use it. Report "file selected (bytes verified)". Never report "accepted" from FileList alone |
| SW fetch to a local backend | Works with host permission | Verified (E2). POST carries `Origin: chrome-extension://<id>`. GET does not. `127.0.0.1` cookies are sent unless `credentials: "omit"` | Every API call is POST with `credentials: "omit"` and a Bearer token. The server checks the token and the extension origin |
| SW suspension | State is lost | Verified: in-memory globals are lost. `chrome.storage.session` survives (E8) | All state lives in `storage.session`. The token is in extension-origin IndexedDB |
| Page submission | Risk of submit during fill | Verified: a capture-phase guard blocks page-triggered `requestSubmit` during the fill (E10) | Guard installed while assistance is active. Blocked attempts are shown to the owner |
| ATS priorities | Industry market share | Replaced by ProRez's own data (below) | Wave 1 Greenhouse, Ashby, Lever. Wave 2 SmartRecruiters, then Workday |
| Vector search | pgvector, HNSW, bge-small | Not adopted. B6 requires the simpler baseline first | Exact normalized match, intents, facets and scope. Benchmark trigram and embeddings in M20C |
| Greenhouse question schema | Public Job Board API GET | Not called (no live access in this phase) | M20C: optional preparation input only. Never the application POST API |

## ProRez ATS distribution (read-only, production, 2026-12-11)

`scripts/m20/ats-distribution.mts` runs a READ ONLY transaction and returns aggregate counts only.

| Provider | All jobs | Active | Active relevant (employers) | Recommended | Saved | Applications |
|---|---|---|---|---|---|---|
| Greenhouse | 69 | 55 | 38 (13) | 2 | 4 | 4 |
| Ashby | 24 | 17 | 14 (7) | 1 | 2 | 1 |
| Lever | 27 | 20 | 13 (9) | 7 | 0 | 1 |
| SmartRecruiters | 41 | 35 | 7 (6) | 2 | 0 | 0 |
| Workday | 12 | 6 | 2 (1) | 1 | 2 | 3 |
| Company site / unknown | 19 (18 demo) | – | – | – | 6 | 9 (demo) |

- M19 packages so far: 2 Greenhouse, 2 Workday.
- Workday has few relevant jobs but a disproportionate share of real applications. It moves up within Wave 2 if that continues.

## Other decisions

- **No `<all_urls>`.** The host permissions are the backend plus the four Wave 1 hosts. Injection is on demand (`scripting.executeScript`) after an owner action, with no declared content scripts.
- **Session identity is the posting**, not the host. `(provider, board token, posting id)` comes from the existing `detectAtsPosting`, plus Greenhouse embed URLs. This is checked against the package's job.
- **The sensitive policy runs first** and is regex-only. No model or embedding ever decides a sensitive declaration. Previously confirmed sensitive answers are **shown**, never filled.
- **Contact data stays in the profile records** (master résumé, approved résumé header, education). The Answer Bank stores only non-profile questions.
