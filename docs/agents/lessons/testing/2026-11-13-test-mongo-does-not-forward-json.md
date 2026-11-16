# test:mongo does not forward --json

- Lesson: `test:mongo` does not forward `--json`, so a JSON report flag on that script never reaches Jest.
- Why: Parse the `Tests:` line instead of expecting an output file.
- Source: #2229
