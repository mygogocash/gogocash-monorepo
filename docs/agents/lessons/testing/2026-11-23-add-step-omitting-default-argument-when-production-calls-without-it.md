# Add a test step that omits a default argument when production calls the function without it

- Lesson: When production calls a function relying on its default argument (such as `countBy(data)`), add a test step that omits that argument instead of always passing it explicitly.
- Why: In #6906, every step passed the limit explicitly to `countBy` (`auth.service.ts:1919, 3608`), allowing the default `limit = 2` to mutate to `1` without any failure.
- Source: #6906 (6906-119d26d.md), 23 Nov 2026
