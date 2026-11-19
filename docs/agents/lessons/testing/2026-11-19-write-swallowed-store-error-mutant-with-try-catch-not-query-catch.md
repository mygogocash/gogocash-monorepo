# Write swallowed-store-error mutants with try/catch around await, not .catch() on queries

- Lesson: Implement swallowed-store-error mutants using `try/catch` around `await` rather than chaining `.catch()` onto a Mongoose query.
- Why: In-memory fake stores return thenables without `.catch`, so M32 and M33 in `#6798` died on the fake with a `TypeError` instead of hitting the store-failure test.
- Source: #6798 (6798-06b7836)
