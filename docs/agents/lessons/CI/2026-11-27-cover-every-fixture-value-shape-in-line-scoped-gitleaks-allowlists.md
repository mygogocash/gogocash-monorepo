# Cover every fixture value shape in line-scoped gitleaks allowlists

- Lesson: When adding a line-scoped `.gitleaks.toml` allowlist for a field such as `event_key`, make its regex cover both hash strings and readable fixture names.
- Why: #6905 G3 left 2 of 31 hits in recording 68 because `event_key` held both sha256 values and `compensation-1`.
- Source: #6905 (`notes/reviews/6905-d26193a.md`)
