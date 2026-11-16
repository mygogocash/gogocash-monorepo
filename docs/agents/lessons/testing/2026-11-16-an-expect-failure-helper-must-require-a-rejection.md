# An expect-failure helper must require a rejection

- Lesson: A helper that expects a store failure must assert that the promise rejects. Mapping a resolved value to an Error makes the test pass whatever happens.
- Why: In #6658, all four broken-store contract tests passed with store errors swallowed.
- Source: #6658
