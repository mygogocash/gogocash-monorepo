# Show a tests-only fix round regresses no mutant by running old and new spec copies together

- Lesson: To show a tests-only fix round regresses no mutant, run each mutant once over the new spec plus a copy of the old spec in one `test:mongo` call (each copy makes its own database) and compare failing tests by title; every other spec file is byte-identical, so its kills cannot move.
- Why: In the #7185 fix 1 re-check, 23 code mutants ran at about 6 s each with 0 regressions, and the new kills read straight off the comparison.
- Source: #7185 (`notes/reviews/7185-a9c4b7c.md`)
