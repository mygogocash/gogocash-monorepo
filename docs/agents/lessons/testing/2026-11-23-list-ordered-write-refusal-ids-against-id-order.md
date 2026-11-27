# Order ids against natural id order in ordered-write refusal contract tests

- Lesson: In an ordered-write refusal contract test, list operation targets against id order (so an item listed after the refused one has a lower id), just as sort pins insert rows against sort order.
- Why: In #6867, mutant R2 passed all 25 store-neutral tests on both the fake and MongoDB when the operation list was ordered by id.
- Source: #6867 (6867-ced5ded.md), 23 Nov 2026
