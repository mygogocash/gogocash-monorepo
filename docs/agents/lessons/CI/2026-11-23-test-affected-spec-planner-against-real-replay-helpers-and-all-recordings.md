# Test affected spec planners against real replay helpers across every recordings folder

- Lesson: Test `affected` spec-selection planners across the repository's real replay helpers (`useRecordedApp('<name>')` and `useAdminSlice('<name>')`, which join bare names to `recorded/`) over every `src/test-support/recorded/*` folder, rather than relying only on direct import graphs or synthetic fixtures.
- Why: In #6871, matching only literal `test-support/recorded/<name>` paths missed 72 of 77 replay bindings and 84 of 147 recorded folders, letting recording-only edits pass with zero specs selected.
- Source: #6871 (6871-5c655ef-firstpass.md, 6871-5c655ef.md), 23 Nov 2026
