# Classify every file blob across four commits after a main merge

- Lesson: To prove a merge of `main` added nothing to a PR, run `git ls-tree -r` across old base, old head, `main`, and new head, and verify every file is either `main`-only (matching `main`'s blob) or PR-only (matching the PR's blob), aside from explicit fix files and regenerated rows.
- Why: On `#6663` round 2, classifying 975 `main`-only files and 46 PR-only files with zero combined blobs proved for every file—not just a sample—that no production code changed.
- Source: #6663 round 2
