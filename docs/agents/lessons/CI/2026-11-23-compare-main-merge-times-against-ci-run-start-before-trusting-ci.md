# Compare main merge times against CI start time before saying CI covers current main

- Lesson: CI runs on `refs/pull/<n>/merge` as built when the run starts; compare `gh pr view <n> --json mergedAt` timestamps on `main` against the CI run start and diff `main`'s moved files against the PR before claiming CI covers current `main`.
- Why: On #6869, #6867 merged mid-CI-run and modified `admin.module.ts` plus two inventories that #6869 also touched.
- Source: #6869 (6869-89beefb-r2.md), 23 Nov 2026
