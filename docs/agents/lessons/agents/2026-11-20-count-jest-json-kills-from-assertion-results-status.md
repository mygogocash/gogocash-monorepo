# Count Jest JSON mutant kills from assertionResults[].status

- Lesson: When a mutant runner parses `jest --json`, count `assertionResults[].status === 'failed'` per file instead of `testResults[].numFailingTests`.
- Why: `testResults[].numFailingTests` does not exist in Jest JSON output, causing #6814's first 15-mutant table to print `per={}` even though every mutant was killed.
- Source: #6814 (6814-efa804f-firstpass)
