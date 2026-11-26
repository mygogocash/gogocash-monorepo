# Recount PR body file-size lines with git diff --numstat

- Lesson: Recount any PR body file-size claim using `git diff --numstat <base> <head> -- <file>` before quoting it, since `--numstat` counts do not depend on the diff algorithm.
- Why: The #6877 PR body claimed the service diff was `+38/-88` (397 lines total), whereas `git diff --numstat` showed `+31/-59` (361 lines).
- Source: #6877 (6877-04c79d6.md), 23 Nov 2026
