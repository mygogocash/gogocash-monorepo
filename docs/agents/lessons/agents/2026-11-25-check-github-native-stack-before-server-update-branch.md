# Check for a GitHub native stack before calling the update-branch endpoint

- Lesson: Check whether a PR is part of a GitHub native stack before choosing `PUT /pulls/<n>/update-branch`; update stacked PRs locally instead.
- Why: `PUT /pulls/<n>/update-branch` returns HTTP 403 (`Updating a stacked PR's branch via this endpoint is not supported`) for PRs in a GitHub native stack (`#6902` with `#6903`), whereas it succeeds on a PR whose base is simply another branch (`#6897` on `#6893`).
- Source: #6902, #6903, #6897, #6893 (`notes/lessons-inbox.md`)
