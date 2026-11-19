# Use /usr/bin/git diff or read the HEAD blob when inspecting money diffs

- Lesson: Inspect money diffs with `/usr/bin/git diff` or read the full file at `HEAD` rather than the RTK-rewritten `git diff`.
- Why: RTK `git diff` truncated middle hunks in `#6810`, hiding the committing mark removed lines until `main` blob was re-read.
- Source: #6810 (6810-99b5be0-firstpass)
