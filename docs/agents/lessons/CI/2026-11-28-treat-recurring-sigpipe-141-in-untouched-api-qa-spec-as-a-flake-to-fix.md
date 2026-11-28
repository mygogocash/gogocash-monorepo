# Treat recurring SIGPIPE exit 141 in an untouched API QA spec under load as a flake to fix

- Lesson: When an untouched shard fails with `policy-category-integrity-qa.spec.ts` exiting `141` (SIGPIPE) instead of `64` under load, retry the failed shard (`depot ci retry <run> --failed --workflow <id>`), and fix the child-writes-to-closed-pipe flake if it recurs rather than relying on retries.
- Why: #6925's merge run 1 stopped on API test shard 2/3 at `policy-category-integrity-qa.spec.ts:355` (expected exit 64, got 141 at load ~10) in a file the PR did not touch.
- Source: #6925 (`notes/lessons-inbox.md`)
