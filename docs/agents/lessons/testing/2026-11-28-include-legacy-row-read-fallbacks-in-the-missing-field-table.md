# Include documented legacy-row read fallbacks in the missing-field table

- Lesson: Add a row in the missing-field table for every documented legacy-row fallback on a recorded read (a row written before a field existed), marking it as either "stored raw at step N" or "unit spec X, and the port PR does not move the read".
- Why: On `#6895`, mutant `OWN5` (`cap-currency-guard.ts:569`) survived all 75 recorded steps and was caught only by `cap-currency-guard.spec.ts`, forcing the re-check to classify it from scratch.
- Source: #6895 (`notes/reviews/6895-6752301-mythos.md`)
