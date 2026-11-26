# A skipped node:test describe is not in the skipped count

- Lesson: When a whole `describe` is skipped (`{ skip: reason }`), node:test prints it as `﹣ <suite> # <reason>` (TAP: `ok N - <suite> # SKIP <reason>`), counts it under `suites`, never registers the tests inside it, and leaves `ℹ skipped` at 0. To prove that a run skipped a suite, read those lines and compare `ℹ tests` with a run that has the missing dependency; do not read `ℹ skipped`.
- Why: The preview-check suite skips its two Chrome-only `describe` blocks when Google Chrome cannot launch. A local run with the Chrome launch made to fail printed `ℹ tests 126` and `ℹ skipped 0`, against 152 tests with Chrome, so the skipped count alone says that nothing was skipped (the counting checked on node 20.20.2, 22.23.4 and 26.13.0).
- Source: #5795
