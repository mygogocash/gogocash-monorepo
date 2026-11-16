# Check commit check-runs before waiting on CI

- Lesson: Before waiting on CI, run `gh api repos/<repo>/commits/<sha>/check-runs --jq .total_count`. If it returns `0`, push a new head — such as `gh pr update-branch` or a merge of `main` that the PR needs anyway — to trigger CI.
- Why: On 16 Nov, several pushed PR heads (#6620, #6628, #6643, #6647) still had 0 check runs after an hour; only pushing a new head started CI.
- Source: #6620, #6628, #6643, #6647
