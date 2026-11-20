# Replay a path-disjoint recorded PR over archived current main before merge

- Lesson: When `main` moves after a recorded-suite PR's merge parent and the PR's added files are path-disjoint, run `git archive` of current `main`, lay the PR's files over it, clone `node_modules`, and run `test:mongo` before merge.
- Why: On #6809, `main` moved 4 commits after the merge parent and the combined tree ran 298 of 298 in 21 s.
- Source: #6809 (6809-d37e291-r2)
