# Count recorded-spec coverage per step using in-test __coverage__ snapshots

- Lesson: Measure a recorded spec coverage per step in a scratch copy by snapshotting `__coverage__` before and after each step, keeping full `FileCoverage` objects (`inputSourceMap`), remapping deltas with `istanbul-lib-source-maps`, and verifying whole-run remapped totals match `coverage-final.json`.
- Why: Whole-run coverage also counts the service code each step's stage runs (`pulls`, earlier releases, attaches), which can mark an arm covered that no recorded step reaches, while saving only maps mismatches `swc` output lines.
- Source: #6786 (6786-4236c6a)
