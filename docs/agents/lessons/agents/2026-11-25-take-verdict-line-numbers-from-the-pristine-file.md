# Take verdict line numbers from the pristine file, never mid-mutation

- Lesson: Take line numbers for a review verdict from the pristine file, never while a mutation session is running in the same worktree.
- Why: A mutant that adds or removes a line shifts every subsequent line number — on `#6893`, the sweep's write guard read as `:300` mid-session instead of `:301` in the pristine file.
- Source: #6893 (`notes/reviews/6893-e218025.md`)
