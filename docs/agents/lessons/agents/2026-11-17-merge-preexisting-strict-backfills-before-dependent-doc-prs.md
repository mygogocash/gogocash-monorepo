# Merge pending strict-check backfills before dependent doc PRs

- Lesson: When an open backfill PR fixes pre-existing `check:lessons:strict` failures on `main`, merge or base on that backfill before merging dependent Tier D doc PRs that touch `check-lessons` integration.
- Why: While `#6655` and `#6659` were both open, `origin/main` failed the strict `Source` integration test on eight legacy lines until `#6655`'s backfill landed.
- Source: #6655, #6659
