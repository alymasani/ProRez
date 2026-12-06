# Defect (FIXED in M16I): Codex executable resolution fails on Windows

Status: FIXED in M16I (2026-12-06): `resolveCodexBinary` (win32 PATH search for codex.exe, vendored npm layout, VS Code `windows-x86_64`), `codexChildEnv` (Windows profile variables only) and 9 regression tests in `lib/studio/codex-resolve.test.ts`. Not done: the spawnability probe in `providerUnavailable` (optional item 4 below). The original analysis follows.

## Symptom
On Windows with the Codex CLI installed through npm and signed in with ChatGPT, every `codex` provider call fails before it starts (`Codex could not start: spawn ... ENOENT`). In the studio worker this surfaces as the provider being unavailable or failing; for M16 analysis the unit fails.

## Evidence (this machine)
- `PATH` contains `C:\Users\<user>\AppData\Roaming\npm`, which holds three launchers: `codex` (extensionless POSIX shim), `codex.cmd`, `codex.ps1`.
- `resolveCodexBinary` (`lib/studio/providers.ts`, ~line 272) walks `PATH` and returns `path.join(dir, "codex")` as soon as `existsSync` is true. On Windows that is the **extensionless shim**, which `child_process.spawn` cannot execute (ENOENT; `spawn(bin, ["--version"])` with the provider's environment reproduces it).
- The native executables work: `...\npm\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe` (v0.172.0) and the VS Code extension's `...\extensions\openai.chatgpt-*\bin\windows-x86_64\codex.exe`. Both start under the provider's minimal environment (`PATH=/usr/bin:/bin:..., HOME, LANG`) and `codex login status` prints `Logged in using ChatGPT` on stderr.

## Root causes (three, independent)
1. **PATH search ignores `PATHEXT`/extensions on win32.** It accepts the extensionless file and never tries `codex.exe`. `.cmd`/`.ps1` launchers also cannot be spawned without a shell, so `.exe` must be preferred or the npm layout must be followed to the vendored native binary.
2. **VS Code extension fallback is POSIX-only.** `os` is `null` on win32, so the fallback returns `null` and the extension's `bin\windows-x86_64\codex.exe` is never found. Its directory is `windows-x86_64`, not `${os}-${arch}`.
3. **The minimal child environment is POSIX-shaped** (`PATH=/usr/bin:/bin:/usr/sbin:/sbin`, `HOME`). It happened to work for the native exe here because Codex falls back to `HOME`, but it omits `SystemRoot`, `USERPROFILE` and `APPDATA`, which other Windows setups may need. Verify before relying on it.

## Workaround used for the pilot (no code change)
Set `PROREZ_CODEX_BIN` to a native `codex.exe` in the worker/runner environment only.

## Proposed targeted fix
In `resolveCodexBinary`:
- On `win32`, for each `PATH` entry try `codex.exe` first, then (as a last resort) resolve the npm layout: `<dir>\node_modules\@openai\codex\node_modules\@openai\codex-win32-<arch>\vendor\<triple>\bin\codex.exe`. Never return the extensionless shim on win32.
- Add the win32 extension layout to the editor fallback: `bin\windows-x86_64\codex.exe` (and `windows-aarch64`).
- In `runCodex`, add `SystemRoot`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `TEMP`/`TMP` to the minimal environment on win32 only (still no application secrets).
- Make `providerUnavailable("codex", ...)` verify spawnability (a cached `--version` probe) so the UI reports "found but cannot be started" instead of a mid-run ENOENT.

## Tests to add
Unit tests with a fake filesystem: (a) win32 PATH containing only the extensionless shim plus `codex.cmd` returns the vendored `.exe` or `null`, never the shim; (b) win32 editor-extension layout is found; (c) POSIX behaviour unchanged; (d) the child environment on win32 contains no variable matching the application's secret patterns.
