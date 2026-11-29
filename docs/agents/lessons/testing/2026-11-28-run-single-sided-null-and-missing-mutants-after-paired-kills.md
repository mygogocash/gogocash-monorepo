# Run single-sided skip-null and skip-missing mutants after paired decoy kills

- Lesson: After a two-sided mutant dies on a pair of null and missing-field decoy rows, run both single-sided variants per method (list, count, one-row read) to confirm each row changes an answer on its own.
- Why: On `#6907` round 2, the combined mutant `MF6` died while single-sided `OWN1` survived; at `eacea9d`, all 18 single-sided variants died by an answer.
- Source: #6907 (`notes/reviews/6907-eacea9d-mythos.md`)
