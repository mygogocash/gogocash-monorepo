# Re-run every recorded spec after a harness or output change

- Lesson: After a change to the recording harness, or to a module's output, re-run every `*.recorded.mongo.spec.ts`, because CI runs no real-MongoDB specs.
- Why: 46 tests in 8 suites failed on main unseen.
- Source: #6620, #6652, #6657, #6658
