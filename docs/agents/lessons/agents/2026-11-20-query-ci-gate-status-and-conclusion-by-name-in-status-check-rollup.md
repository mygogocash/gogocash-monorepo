# Query CI / CI gate status and conclusion by name before citing statusCheckRollup

- Lesson: Because `gh pr view --json statusCheckRollup` can omit `CI / CI gate` or show an empty conclusion while CI is still running, query the gate's `status` and `conclusion` by name and report the final total and `notDone` count before citing CI.
- Why: On #6822, the first rollup showed 25 checks without the gate, the second showed 26 with an empty gate, and only the third showed `COMPLETED`/`SUCCESS` (14 `SUCCESS`, 12 `SKIPPED`).
- Source: #6822 (6822-a23a4d6-firstpass)
