# A non-TTY test run hides per-suite lines

- Lesson: An `apps/api` `npm test` run that is not a TTY prints no per-suite PASS lines, and a Vitest 4 agent run the same day prints no per-file lines.
- Why: Read Jest with `npm test -- --json --outputFile` and check per-file status and `numTotalTests`. Read Vitest with `--reporter=json --outputFile`.
- Source: #5169
