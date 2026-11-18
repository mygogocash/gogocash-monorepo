# When main moves under a PR in review

- Lesson: When main moves under a PR in review, compare the merged tree's Mongo-boot require.cache with current main's, not only with the PR's merge base.
- Why: Main's #6725 added a static `@prisma/client/runtime/client` import, so the merged tree showed 42 Postgres modules against the base's 40, with this PR adding none.
- Source: #6747 ([6747-906087d-r2])
