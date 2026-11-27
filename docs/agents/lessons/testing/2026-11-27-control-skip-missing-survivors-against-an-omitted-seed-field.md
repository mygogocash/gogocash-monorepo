# Control skip-missing survivors against a field the seeds already omit

- Lesson: Before calling a "skips missing" survivor an adapter or store gap, run the same mutant on a field the contract seeds already omit or set to `null` as a positive control.
- Why: On #6916, seeing E4 and E5 die on omitted/null fields proved the stores and method worked and the survivor was strictly missing seed coverage.
- Source: #6916 (`notes/reviews/6916-d1c2a39.md`)
