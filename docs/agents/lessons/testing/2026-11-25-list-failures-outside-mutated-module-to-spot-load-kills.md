# List failing tests outside the mutated module after a session to spot load kills

- Lesson: After a mutation session, list every failing test that lies outside the mutated module's own steps so load-caused kills are spotted immediately.
- Why: Failures caused by high runner load surface outside the mutated module's steps (`#6893` verified 0 such failures across 124 mutants while load reached ~117).
- Source: #6893 (`notes/reviews/6893-e218025.md`)
