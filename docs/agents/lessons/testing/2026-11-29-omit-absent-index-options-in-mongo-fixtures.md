# Omit absent index options in MongoDB fixtures

- Lesson: When a real MongoDB fixture creates indexes from descriptors, include `partialFilterExpression` only where the descriptor supplies a filter.
- Why: The native driver sends an explicitly undefined option as BSON null. MongoDB 8.3.7 rejects `partialFilterExpression: null` before any test can run. Part 7's operator recordings passed setup when the fixture omitted the option for ordinary unique indexes.
- Source: #6403 Part 7 PR A, operator recordings setup on MongoDB 8.3.7.
