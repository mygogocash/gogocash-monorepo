# Parse Jest summary counts by label because skipped precedes passed

- Lesson: When parsing Jest's `Tests:` summary line in scripts, match counts by their label (`skipped`, `passed`, `total`) rather than assuming `passed` comes first.
- Why: Jest prints `skipped` before `passed` (`Tests: 144 skipped, 1 passed, 145 total`), which caused a positional parser on #6918 to report 37 passing single-step runs as failures.
- Source: #6918 (`notes/reviews/6918-015f8a3.md`)
