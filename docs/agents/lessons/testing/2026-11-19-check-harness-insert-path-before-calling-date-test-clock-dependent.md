# Check the harness insert path before calling a createdAt date test clock-dependent

- Lesson: Read the test harness insert path before flagging a date test as clock-dependent: a raw `insertMany` preserves the provided `createdAt`, whereas Mongoose `create` or `save` stamps the real clock.
- Why: On `#6787` round 3, bonus-period tests stored the join date in `createdAt` through raw MongoDB inserts, so they did not depend on today date.
- Source: #6787 (6787-39546d5-r3)
