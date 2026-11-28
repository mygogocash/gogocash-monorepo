# Count the PR body list or git show --stat before copying header counts into a merge note

- Lesson: Count the PR body's own item list or `git show --stat` before copying any finding or file count into a merge note; treat a PR body's header count as a claim, not evidence.
- Why: #7106's merge note copied the header count "11 findings across 10 paths", and the strict merger stopped because the PR body's list named 9 files while `7f913e5bc4` edited those 9 and added 5 split files.
- Source: #7106 (`notes/lessons-inbox.md`)
