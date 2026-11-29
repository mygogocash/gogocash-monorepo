# Intersect a new main test's import closure with PR files before replaying it

- Lesson: When a merge of `main` brings a new test into a PR tree, trace its relative and `src/` imports to a transitive closure and intersect that with the PR's changed files before deciding whether a replay is needed.
- Why: On `#7093`, tracing `#7105`'s new `user-admin-service.recorded.mongo.spec.ts` yielded 76 files with 0 overlap against `#7093`'s 10 files, proving it ran `main`'s code only.
- Source: #7093 (`notes/reviews/7093-428493a.md`)
