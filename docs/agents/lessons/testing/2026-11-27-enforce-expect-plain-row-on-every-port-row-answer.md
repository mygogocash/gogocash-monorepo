# Probe toEqual port contracts with Object.create prototypes and extra-field mutants per method

- Lesson: When a port contract checks row answers with `toEqual` and a single sorted-keys test, probe it with a mutant returning the same fields on an object with a prototype (`Object.create({ save })`) and a mutant adding a field to each other row-returning method unless every row answer uses `expectPlainRow` or `toStrictEqual`.
- Why: On #6910, both prototype (`PR1`) and extra-field (`PR2`) mutants passed all 168 tests across both contracts, the recorded suite, and hardening specs.
- Source: #6910 (`notes/reviews/6910-24e5690.md`)
