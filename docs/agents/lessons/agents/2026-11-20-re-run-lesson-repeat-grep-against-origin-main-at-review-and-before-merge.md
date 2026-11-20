# Re-run the repeat grep against origin/main at review time and again before merge

- Lesson: Re-check new lesson files against `origin/main` both during review and immediately before merging a daily lessons PR, rather than checking only against the drafter's base.
- Why: On #6813, 23 lesson files merged to `main` after the PR's merge base, causing drafted files 68 and 73 to repeat #6807 and #6809.
- Source: #6813 (6813-7c61805)
