# Use `randomInt` from `node:crypto` for retry jitter, not `Math.random()`

- Lesson: Use `randomInt` from `node:crypto` instead of `Math.random()` for retry jitter.
- Why: Calling `Math.random()` fails `src/common/math-random.sweep.spec.ts`.
- Source: #6621
