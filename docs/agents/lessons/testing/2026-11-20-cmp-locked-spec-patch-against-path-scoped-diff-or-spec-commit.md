# Compare a locked-spec patch against a path-scoped diff or spec commit alone

- Lesson: To prove a locked-spec patch is the only change, `cmp` the patch against the path-scoped diff or the spec commit alone rather than an unscoped `git diff <build head> <final head>`.
- Why: Once `main` is merged between the build and final commits, the unscoped diff includes unrelated changes (36 files and +19022 lines on #6811).
- Source: #6811 (6811-2d27a10-firstpass)
