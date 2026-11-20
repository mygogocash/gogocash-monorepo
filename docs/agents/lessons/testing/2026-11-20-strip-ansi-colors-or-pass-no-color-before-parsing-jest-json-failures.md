# Strip ANSI colour codes or pass --no-color before parsing jest --json failureMessages

- Lesson: Pass `--no-color` to Jest or strip ANSI escape sequences before parsing `jest --json` `failureMessages` in a mutant runner.
- Why: On #6818, a line-start regex failed to match coloured `expect(` lines, leaving blank failure reasons on 7 of 8 rollback mutants.
- Source: #6818 (6818-06ae61f)
