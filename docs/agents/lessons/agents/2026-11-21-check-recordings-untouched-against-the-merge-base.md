# Check recordings untouched against the merge base

- Lesson: Check "recordings untouched" against the merge base, `git diff $(git merge-base origin/main HEAD) HEAD -- apps/api/src/test-support/recorded`, rather than two-dot `origin/main..HEAD`.
- Why: On #6847, after #6843 landed, the two-dot form printed 410 files and 58,247 deletions for a PR that edits no recording.
- Source: #6847 (recordings diff), 21 Nov 2026
