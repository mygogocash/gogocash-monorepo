# git diff --no-index --check exits 1 for a clean new file

- Lesson: `git diff --no-index --check /dev/null` against a new file exits 1 because the file differs from `/dev/null`, even when the file is clean.
- Why: Exit 3 with output is a real whitespace problem. A loop that keeps the last status reports a false red.
- Source: #5710
