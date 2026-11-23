# Regenerate tx-sites on merge conflicts and prove by diffing base-to-head against main-to-merge

- Lesson: When `docs/migration/tx-sites.json` or `tx-sites.md` conflicts in a merge of `main`, run `npm run audit:transaction-inventory -w gogocash-api` on the merged tree (then `audit:call-sites` and `audit:mongo-feature-inventory` for an empty diff) and prove the merge by comparing the PR's base-to-old-head `tx-sites.json` diff against the main-to-merge diff with count lines filtered out.
- Why: When #6936 (Part 43) landed on `main`, #6945 and #6952 went conflicting because two Parts editing the Counts table always collide in `tx-sites`.
- Source: #6936, #6945, #6952 (T3 log / coordinator inbox), 23 Nov 2026
