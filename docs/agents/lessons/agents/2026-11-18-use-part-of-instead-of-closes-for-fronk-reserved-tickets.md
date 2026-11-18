# Use Part of #N instead of Closes #N on tickets Rule B reserves for Fronk

- Lesson: For any ticket that Rule B reserves for Fronk (p0, cashback, ledger, billing), write `Part of #N` or `Fixes the bug in #N (stays open for Fronk)` in the PR body rather than `Closes #N`, or reopen the ticket immediately with a note if a merge auto-closed it.
- Why: A PR body with `Closes #N` auto-closes the issue when merged into `main`, which caused `#6730` to auto-close `#6714`.
- Source: #6730, #6714 (coordinator inbox 17 Nov 2026)
