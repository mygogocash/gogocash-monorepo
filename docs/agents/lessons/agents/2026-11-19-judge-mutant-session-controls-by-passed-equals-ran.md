# Judge mutant session controls by passed == ran rather than passed == total

- Lesson: In the mutant session runner, evaluate control runs using `passed === ran` (total minus pending) instead of `passed === total` so `-t` filtered controls can be `mustPass`.
- Why: Under `passed === total`, `-t` alone-controls could not be marked `mustPass` to halt runs whose new tests failed on their own.
- Source: #6787 (6787-39546d5-r3)
