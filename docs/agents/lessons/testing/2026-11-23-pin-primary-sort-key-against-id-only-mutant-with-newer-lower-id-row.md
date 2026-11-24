# Seed a newer row with a lower id and mutate away the primary sort key

- Lesson: For a sorted read with an `_id` tie-break, run a mutant that keeps only the `_id` tie-break key and seed one matching row that is newest by the primary sort key but has the lowest id (`rowId(0)` inserted first).
- Why: In #6870 and #6875, seeded ids rose monotonically with timestamps so `sort({ _id: -1 })` passed every contract and recorded answer.
- Source: #6870, #6875 (6870-6e04570.md, 6875-9e1416c.md), 23 Nov 2026
