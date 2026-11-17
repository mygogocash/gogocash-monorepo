# Compare PR body counts against the head run in fix-round re-checks

- Lesson: In a fix-round re-check, compare the PR body's test counts and claims against the head commit's own run, and inspect `userContentEdits` to see whether anyone edited the body after round 1.
- Why: In `#6643` round 2, the PR body was never edited after round 1 and still quoted 64 tests while the new head actually ran 65.
- Source: #6643 round 2
