# Check commit check-runs before waiting on CI

- Lesson: Before waiting on CI, run `gh api repos/<repo>/commits/<sha>/check-runs --jq .total_count`. If it returns `0`, push a new head to start CI: `gh pr update-branch`, or the merge of `main` the PR needs anyway. The root cause is not known yet; if it keeps happening, check Depot.
- Why: On 16 Nov, several pushed PR heads (#6620, #6628, #6643, #6647) still had 0 check runs after an hour; only pushing a new head started CI.
- Source: #6620, #6628, #6643, #6647
