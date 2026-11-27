# Run a scratch copy of bin/lane-evidence-check without the draft gate on Draft PRs

- Lesson: On a Draft lane PR, run a scratch copy of `bin/lane-evidence-check` with its draft gate disabled; the unmodified script stops at exit 3 and hides shared-file evidence gaps that will fail once the PR is marked ready.
- Why: Running without the draft gate on #6944 caught four `docs/migration` files listed only by basename (exit 4).
- Source: #6944 (6944-eb6bc4d.md), 23 Nov 2026
