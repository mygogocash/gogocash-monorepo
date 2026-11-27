# Enforce expectPlainRow on every port row answer, not only one test

- Lesson: Call `expectPlainRow` (or `toStrictEqual`) on every row-returning port method in a contract, including inserts and updates.
- Why: On #6910, probing with `Object.create({ save })` and extra fields passed 168 tests across `toEqual` checks until `expectPlainRow` was applied to every method.
- Source: #6910 (`notes/reviews/6910-24e5690.md`)
