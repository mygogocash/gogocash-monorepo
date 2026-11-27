# Trust the Tests summary line, not unsetVariablesHint, under JEST_TEST_NAME_PATTERN

- Lesson: When narrowing `test:mongo` with `JEST_TEST_NAME_PATTERN`, verify execution from the `Tests:` summary line and `every spec file ran a test: 1 ran`, ignoring `unsetVariablesHint` printed on pattern-skipped tests.
- Why: A narrowed single-step run on #6890 printed 89 skipped tests with `unsetVariablesHint` even though the target step ran.
- Source: #6890 (`notes/reviews/6890-4a1d7a8.md`)
