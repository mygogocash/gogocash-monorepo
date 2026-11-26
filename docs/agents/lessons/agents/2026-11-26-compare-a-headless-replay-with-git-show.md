# Compare a headless replay with git show

- Lesson: A cheaper-check replay made with `git archive` and `git read-tree` has no HEAD commit. Compare each restored file with `git show <head>:<path>`, not with `git diff` against HEAD.
- Why: #7016's merge session had to compare that way because the archive copy had no commit to be HEAD.
- Source: #7016 (`notes/lessons-inbox.md`)
