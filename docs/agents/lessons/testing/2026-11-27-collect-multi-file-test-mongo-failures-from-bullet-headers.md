# Collect failures from deduplicated bullet headers on multi-file test:mongo runs

- Lesson: When running `test:mongo` with two or more spec files, collect failing test names from Jest's `●` headers and deduplicate them rather than looking for per-test `✕` lines.
- Why: Multi-file `test:mongo` runs omit per-test `✕` lines and repeat `●` headers in the summary (#6921).
- Source: #6921 (`notes/reviews/6921-6e0897c.md`)
