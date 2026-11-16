# A Closes line in a squash commit did not close the issue

- Lesson: Put the closing keyword in the PR body when the issue should close. Changing that body to Part of stops the auto-close, but a Closes line in an inner commit still lands on main.
- Why: Under this repo's squash (COMMIT_MESSAGES, gh pr merge with no body), a Closes line only in an inner commit copied onto main did not auto-close (#4001 and #3993, learned 28 Oct 2026). A Closes line in the PR body did: #4405 closed #4357 two seconds later.
- Source: #4001
