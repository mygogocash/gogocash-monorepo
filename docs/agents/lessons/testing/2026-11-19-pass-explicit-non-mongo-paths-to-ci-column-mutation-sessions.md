# Pass explicit non-.mongo.spec.ts paths to CI-column mutation sessions

- Lesson: When running a mutation session without a replica set, pass explicit non-`*.mongo.spec.ts` spec paths to the CI column.
- Why: Skipped `*.mongo.spec.ts` suites cause the session `mustPass` control to abort on `"no test ran"` (stopping the `#6794` CI-column run at 207 of 492 passed).
- Source: #6794 (6794-ceeb456)
