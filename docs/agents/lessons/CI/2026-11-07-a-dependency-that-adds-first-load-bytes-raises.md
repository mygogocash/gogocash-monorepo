# A dependency that adds first-load bytes raises perf-budgets.json in the same PR

- Lesson: Before asking for review on a PR that adds a runtime dependency or grows first-load JavaScript, read the `Perf budgets` check on its head; if it is over, either cut the bytes or reset the over budgets in `perf-budgets.json` by its `budgetRule` (measured plus 5%, rounded up to the next 5 KB), set `measured.<app>`, and say why in the PR and in `docs/frontend/perf-baseline.md`.
- Why: The check sits outside `CI / CI gate`, so the gate stays green while it is red; PR #5748 (the `motion` library, about 19 KB gzip per admin page) failed review round 2 on all three admin budgets, and once merged a red check would hide the next real growth.
- Source: #5709 (M2), review round 2 of PR #5748 (M1)
