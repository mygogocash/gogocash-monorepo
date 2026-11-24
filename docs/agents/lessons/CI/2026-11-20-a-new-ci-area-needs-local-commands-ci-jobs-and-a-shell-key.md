# A new scripts/ci/areas.json area needs localCommands, ciJobs and a shellKey

- Lesson: A proposed `scripts/ci/areas.json` area carries `localCommands` (each `label` equal to the `run` label in `.githooks/pre-push`), `ciJobs` (the `ci.yml` job ids) and a `shellKey`, besides `id`, `ci` and `paths`, and its `paths` equal the `ci.yml` filter of the same id, in the same order.
- Why: `scripts/ci/touched-areas.test.mjs` ("areas.json loads with required shape") fails on an area without `localCommands[]` or `ciJobs[]`, and `scripts/ci/touched-areas.mjs` emits a `KEY=0/1` line for the pre-push gate only for an area with a `shellKey`, so the proposed pre-push steps would never run; the area first proposed for the Squawk linter had only `id`, `ci` and `paths`.
- Source: #6845
