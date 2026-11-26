# Verify byte-identical commit claims by hashing the function text at each commit

- Lesson: Verify any "byte-identical at `<commit>`" claim in a PR body by hashing the function's text at each named commit.
- Why: On `#6979` round-3 re-check (`N-1`), the first named commit differed from the later commit by an `export` keyword.
- Source: #6979 (`notes/reviews/6979-e4124db.md`)
