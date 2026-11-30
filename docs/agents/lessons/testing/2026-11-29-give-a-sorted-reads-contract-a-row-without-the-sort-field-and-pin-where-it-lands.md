# Give a sorted read's contract a row without the sort field, and pin where it lands

- Lesson: Give a sorted read's contract a row without the sort key and pin where it lands.
- Why: On #7128, MongoDB puts a missing `sort_order` first, PostgreSQL puts NULL last by default, and a fake ordering missing-last passed all 32 contract tests.
- Source: #7128 (`notes/reviews/7128-97eb479.md`)
