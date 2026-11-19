# Pin hydrated vs lean port reads with a non-casting stored value and lean-read mutant

- Lesson: Pin a hydrated port read in the contract or a recorded step with a stored value that fails or differs when uncast, and verify with a `.lean()` read mutant.
- Why: Without a non-casting row, a `.lean()` mutant on `findLineThread` in `#6793` passed the MongoDB contract 50 of 50 and failed only in recorded step 78 and the CI adapter spec.
- Source: #6793 (6793-afb7418)
