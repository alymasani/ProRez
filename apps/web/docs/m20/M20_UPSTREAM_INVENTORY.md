# M20 upstream inventory and third-party notices

The repositories were cloned shallowly into a temporary scratch folder for reading only. They are not vendored or committed. Licenses were read from each repository's LICENSE file at the pinned commit.

| Repository | Pinned commit | Commit date | License (actual file) | What we looked at | Reuse |
|---|---|---|---|---|---|
| ritsth/job-autofill-extension | `9abc9c7385e2a77f3da6d45b752b857ccb5747b3` | 2026-11-25 | MIT | MV3 TypeScript layout, per-ATS adapters, side panel, native setters | Pattern only: separate adapters plus shared primitives. Not adopted: `<all_urls>` content scripts |
| ChamPro/ats-autofill | `18d13f0ce963074435cdb59b389a933ee69ea313` | 2026-11-11 | MIT | Multi-signal detection, guard words, read-back, contamination check, Workday handling | **Principle adapted, code independently written:** a keyword only maps when no disqualifying qualifier (another person, an organization, another time) is present (`lib/autofill/intents.ts` header credits it). Read-back plus contamination sweep follows the same idea. Not adopted: React-fiber manipulation for Workday |
| nusyislam/application-autofill | `643644ca8d12e89a99e9926f62c9430882c48999` | 2026-12-11 | MIT | Deterministic-first rules, review indicators, untrusted page text | Pattern only: page text rendered with `textContent` and treated as data |
| sandeepvijayarao09/autofill-pro | `dcff8350aa9bf79ee94aadf7c048c936fd8edb76` | 2026-12-01 | MIT | Label corpus, stress forms, preview and undo | Pattern only: adversarial minimal-pair label cases in `lib/autofill/resolve.test.ts` were written fresh |
| bitwarden/clients (sparse: autofill) | `707d337e0ae7b25fe09659743cca01e063790e84` | 2026-12-11 | GPL-3.0 and Bitwarden License (mixed) | Shadow-DOM traversal, visibility checks, debounced MutationObserver | **Reference only. No code copied** (license incompatible with copying into ProRez, which is MIT) |

## Third-party notices

The ProRez Autofill extension and `lib/autofill/` contain **no code copied from these repositories**. One design principle is acknowledged:

> Qualifier-exclusion field mapping: adapted from ChamPro/ats-autofill (MIT License, Copyright (c) the ats-autofill contributors), commit 18d13f0. Independently implemented.

Runtime dependencies added by M20: none. Dev dependencies added: `esbuild@0.28.2` (MIT, already present transitively) and `@types/chrome@0.3.10` (MIT).

If code is copied from an MIT repository later, add its copyright and license text here and in the extension's build output before distribution.
