# Read a reader's whole-row cases before deciding which columns need a stored-null marker

- Lesson: For a DDL-only slice, read every reader contract's harness doc and its whole-row `toStrictEqual` cases (new row versus legacy row), not only the port types, before deciding which columns need a stored-null marker.
- Why: #7227 folded 11 `support_threads` columns that the store contract compares whole and keeps apart.
- Source: #7227 (`notes/reviews/7227-b7d95fb.md`)
