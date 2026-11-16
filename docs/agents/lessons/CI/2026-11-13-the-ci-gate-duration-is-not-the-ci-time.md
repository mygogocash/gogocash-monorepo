# The CI gate duration is not the CI time

- Lesson: Time CI from the first `CI /` job start to gate completion. Sort `gh api search/issues` by `created`, and salt a URL-keyed cache of an unbounded listing with the window end.
- Why: Measured on 13 Nov 2026: `CI / CI gate` is an `if: always()` aggregator, so its own duration is seconds. The default search order dropped and duplicated PRs across pages. A listing URL with no time bound goes stale in a URL-keyed cache.
- Source: #6655 (this PR), coordinator's notes, 13 Nov
