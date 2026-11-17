# Compare full-index diffs after merging main

- Lesson: After merging main into a PR, `cmp` the `git diff --full-index` of the PR's own range with the same diff from main to the new head, excluding generated migration inventories.
- Why: On #6592 round 4 (16 Nov 2026) that byte compare, blob ids included, was what showed the PR's versions survived. A unit `npm test` run lists `*.mongo.spec.ts` as pending, so those counts are not the real-Mongo run.
- Source: #6592
