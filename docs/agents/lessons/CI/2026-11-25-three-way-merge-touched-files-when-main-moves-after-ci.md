# Three-way merge touched files with git merge-file when main moves after CI

- Lesson: When `main` moves after a PR's CI push and touches a file the PR edits, 3-way merge each touched file with `git merge-file -p <main> <base> <head>` and run the affected suites on that result before calling the merge green.
- Why: A PR's check runs test the merge ref as built at push time (`#6995` merged onto `371ba73aa` before `#6979` and `#6845` landed), leaving later overlapping `main` changes untested.
- Source: #6995, #6979, #6845 (`notes/reviews/6995-a70f11d.md`)
