# Evaluate pass-through filter mutants in Node before running the test suite

- Lesson: Before running a gap mutant on a pass-through port method, evaluate its filter transform in Node against both a production-shaped filter and every filter the contract sends.
- Why: On #6916 run 5, checking that the transform changed the production filter and was a no-op on contract filters settled 14 survivors before any slow MongoDB run.
- Source: #6916 (`notes/reviews/6916-4fd44a7.md`)
