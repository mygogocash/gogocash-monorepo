# Update a stacked child with merge-tree after a squash

- Lesson: After a parent squash, do not use GitHub's update-branch on the child. The child still carries the parent's original commits, so the update conflicts add/add on every file the parent created. Merge with `git merge-tree --write-tree` using the parent's head as the merge base, then `git commit-tree` with both parents, and check the child's own diff is unchanged.
- Why: That update was clean for #7018: its own diff stayed verbatim-identical and the push fast-forwarded.
- Source: #7018 (`notes/lessons-inbox.md`)
