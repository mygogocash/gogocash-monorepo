# An optional last constructor argument is absent in old specs

- Lesson: When behaviour sits behind an `@Optional()` last constructor argument, diff a recorded or hand-built Nest module's providers against the production module, and add one test that passes the real dependency with a non-default row.
- Why: On 16 Nov 2026, reviewing #6401 Part 2, `tasks.recorded.mongo.spec.ts` listed `TasksService` and not `ReferralProgrammeService`. Nest left the optional argument undefined, so every recording pinned the no-settings money path.
- Source: #6401
