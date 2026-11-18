# Read node --test counts from quiet's log file or pass --test-reporter=tap

- Lesson: When running `node --test` under `quiet` on Node 26, grep the printed log file for the spec reporter's `tests <N>` and `pass <N>` lines (prefixed with `ℹ`) or pass `--test-reporter=tap` so `quiet` prints the summary.
- Why: `quiet`'s summary regex looks for TAP `# tests N` / `# pass N` lines, so on `#6760` round 2 (312 tests) and `#6778` (134 tests) `quiet` printed only its exit line with no test counts.
- Source: #6760 ([6760-962a69c-r2]), #6778 ([6778-88fc47b])
