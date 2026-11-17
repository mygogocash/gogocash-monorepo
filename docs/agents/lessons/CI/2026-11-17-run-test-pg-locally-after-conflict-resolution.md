# Run test:pg locally after resolving conflicts in Postgres spec PRs

- Lesson: After resolving a merge conflict in a PR that touches PostgreSQL specs, run `test:pg` on the merged tree yourself before relying on CI.
- Why: No Depot workflow runs the PostgreSQL suites, so CI cannot catch a `test:pg` break introduced during conflict resolution.
- Source: #6621 round 2
