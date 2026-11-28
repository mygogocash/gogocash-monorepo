# Mutate every schema and audit source feeding a derived-path test

- Lesson: To prove a test that derives paths from schemas and audit tables, add a synthetic path to each input source as a mutant (such as a new `ObjectId` `@Prop` and a new `Mixed` entry in `audit/mixed-object-id-paths.ts`) and verify both fail the test.
- Why: On `#6925` fix round 2, mutants `P1` and `P2` each failed all four caller-id tests, proving both sources feed `userIdPaths`.
- Source: #6925 (`notes/reviews/6925-5782c59.md`)
