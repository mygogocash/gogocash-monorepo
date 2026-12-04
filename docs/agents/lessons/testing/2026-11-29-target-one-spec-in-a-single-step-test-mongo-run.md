# Target one spec in a single-step test-mongo run

- Lesson: When picking a recorded step by name, pass only the containing spec to `test:mongo`.
- Why: On #7257, naming both specs made the runner exit 1 even when Jest passed the chosen step, because the other spec ran no tests.
- Source: #7257
