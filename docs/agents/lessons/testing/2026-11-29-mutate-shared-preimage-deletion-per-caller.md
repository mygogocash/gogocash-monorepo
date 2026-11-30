# Mutate shared preimage deletion per caller

- Lesson: For a restore helper with several callers, apply caller-specific filter and session mutants when the preimage is null.
- Why: The shared #7259 helper mutant showed that the delete branch was exercised. Only the caller-specific mutants showed which case pinned each caller.
- Source: #7259
