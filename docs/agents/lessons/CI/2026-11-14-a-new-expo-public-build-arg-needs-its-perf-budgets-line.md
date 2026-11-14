# A new EXPO_PUBLIC_* build arg needs its line in the perf-budgets workflow, in the same commit

- Lesson: When a PR adds an `ARG EXPO_PUBLIC_*` to the app-web Dockerfiles, add the same key to the `web` job env of `.depot/workflows/perf-budgets.yml` in the same commit: `"perf-budget-placeholder"` when the bake value is a `${...}` secret, `""` for an ARG with no default and no bake arg. A plan for a new build arg should name that file.
- Why: `scripts/ci-workflows.test.mjs` ("Perf budgets builds each app with the production flags") requires the perf job's `EXPO_PUBLIC_*` keys to equal the production image's keys exactly, so a key on one side only fails it in both directions, and the pre-push gate (`npm run test:ci-workflows`) then refuses the push. The #3670 Part 1 plan listed every other file but not this one, and `.depot/**` is founder-locked.
- Source: #3670 Part 1 (`scripts/ci-workflows.test.mjs`)
