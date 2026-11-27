# Force ordering or exclude free-running races from per-store mutant kill counts

- Lesson: Either force execution order with a barrier or exclude free-running race tests from a mutant's per-store kill table.
- Why: In #6933, mutant UP11 failed 9 tests in memory and 8 on MongoDB solely because an uncontrolled activation/purchase-start race finished in the passing order on MongoDB.
- Source: #6933 (6933-d3e117a.md), 23 Nov 2026
