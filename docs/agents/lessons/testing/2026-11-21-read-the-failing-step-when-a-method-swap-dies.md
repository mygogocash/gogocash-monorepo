# Read the failing step when a method swap dies

- Lesson: When an answer-only re-run kills a mutant that swaps a model method (`findById` to `findOne`), read the failing step names first. A failure step whose spy names the original method dies because the mutant escapes the injected failure.
- Why: On #6852, R2 and R3 died answer-only only on steps 305, 308, and 309, all failure steps.
- Source: #6852 (findById swap), 21 Nov 2026
