# Never run git checkout in the main checkout from a review session, and verify its HEAD before scanning

- Lesson: Reviewers must never touch any checkout outside their own worktree, and the coordinator must verify the main checkout's `HEAD` before trusting a hidden-code scan run from it.
- Why: Two reviewers ran `git checkout --detach <PR head>` in the main checkout after briefs said to run the scanner 'from a checkout of `origin/main`', leaving the main checkout detached at `#6760` for about 17 minutes while hidden-code scans ran from it.
- Source: #6760 (coordinator inbox 17 Nov 2026)
