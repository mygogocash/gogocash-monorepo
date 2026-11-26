# Escape a hash in a node test name before matching TAP

- Lesson: `node --test` TAP escapes a `#` in a test name as `\#`. A harness that matches `not ok N - <name>` must escape the same way, or every test whose name contains an issue number reads as missing.
- Why: #7029's mutation harness missed tests whose names included `#NNNN` until it escaped the hash.
- Source: #7029 (`notes/reviews/7029-4f42b82.md`)
