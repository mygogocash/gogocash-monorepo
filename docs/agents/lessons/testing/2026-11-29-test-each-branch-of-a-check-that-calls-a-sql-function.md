# Test each branch of a CHECK that calls a SQL function

- Lesson: Give a CHECK that calls a SQL function one schema-spec test per branch: the drift snapshot records the function's name only, not its body.
- Why: In #7214, four function-branch mutants survived both the schema spec and schema-drift.
- Source: #7214 (`notes/reviews/7214-8fc41c7.md`)
