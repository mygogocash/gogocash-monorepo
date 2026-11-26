# An empty path list makes git archive export the whole tree

- Lesson: Check a path-list count before `git archive <tree> -- <paths>`. With an empty list, `git archive` exports the whole tree. Build the list in Python on macOS, where `/bin/bash` 3.2 has no `mapfile`.
- Why: #7047's review showed an empty path array export every file in the tree.
- Source: #7047 (`notes/reviews/7047-4f6cdc7.md`)
