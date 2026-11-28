# Seed a second member row before the target in delete and patch contract tests

- Lesson: A delete or patch method needs a positive contract test with a second member's row stored before its target, or an empty-filter `deleteOne({})` mutant survives MongoDB and dies only to a mock.
- Why: In #6891, mutant P13 survived MongoDB until a second member's row was stored ahead of the target.
- Source: #6891 (6891-10505fe.md), 23 Nov 2026
