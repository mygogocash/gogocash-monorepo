# Assert TTL index key and partialFilterExpression and verify recordings are not copies

- Lesson: A TTL index assertion must verify the index key and `partialFilterExpression` rather than only name and `expireAfterSeconds`, and a recording copied verbatim from another step is not evidence.
- Why: In #6890, mutants T5, T6, and T7 survived and recordings 19, 28, and 29 were copies of step 09.
- Source: #6890 (6890-14e96e0.md), 23 Nov 2026
