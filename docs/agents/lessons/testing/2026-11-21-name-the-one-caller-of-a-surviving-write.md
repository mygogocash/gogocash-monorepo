# Name the one caller when a write mutant is not reached

- Lesson: When a body excuses a surviving write mutant as not reached, name the one caller from `git grep <method> -- ':!*.spec.ts'`.
- Why: On #6842 the write is called only by the hourly entitlement refresh, while the lesson and body said the webhook reaches it.
- Source: #6842 (not reached), 21 Nov 2026
