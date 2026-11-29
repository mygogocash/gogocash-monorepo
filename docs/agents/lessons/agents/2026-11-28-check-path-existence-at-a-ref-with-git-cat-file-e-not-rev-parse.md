# Check path existence at a git ref with git cat-file -e, not git rev-parse

- Lesson: Check whether `<ref>:<path>` exists using `git cat-file -e "<ref>:<path>"` rather than checking for non-empty stdout from `git rev-parse "<ref>:<path>"`.
- Why: `git rev-parse "<ref>:<path>"` prints its argument on stdout even when the path is missing, causing a `#6907` existence check to report all 36 PR paths as already on `main`.
- Source: #6907 (`notes/reviews/6907-7adfc08.md`)
