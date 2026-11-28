# Filter [mongo-test] skipped in src/ lines before grepping test:mongo output

- Lesson: Pipe `test:mongo` output through `grep -v 'skipped in src/'` before grepping for failure words such as `refused`, and read the full Jest summary rather than truncating with `tail`.
- Why: On `#7105` re-check 2, `[mongo-test] skipped in ...` lines matched `refused` and pushed Jest's summary out of `tail`, forcing two single-step runs to be repeated.
- Source: #7105 (`notes/reviews/7105-ccc558d.md`)
