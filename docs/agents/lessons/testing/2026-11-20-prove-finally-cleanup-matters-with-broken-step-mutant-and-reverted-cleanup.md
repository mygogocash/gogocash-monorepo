# Prove try/finally cleanup matters by breaking the step and reverting the cleanup

- Lesson: To show that a `try/finally` cleanup in a recorded step matters, break that step's answer with a one-line production mutant and run the spec with the cleanup reverted: the old code fails that step plus a later collection read, while the new code fails only one step.
- Why: On #6809 F7, 99 of 101 steps were passing without the `finally` (two failed) and 100 of 101 with it (one failed).
- Source: #6809 (6809-d37e291-r2)
