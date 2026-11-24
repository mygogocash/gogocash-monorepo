# Seed the text form of each non-text input

- Lesson: When a contract test says a value that is not text adds no branch, seed rows holding the text form of each such input (`'7'`, `'null'`, `'undefined'`). Rows with no id and an empty id catch only branches that match null or `''`.
- Why: On #6857, M-S1 passed the in-memory and the MongoDB contract and died only on filter text.
- Source: #6857 (text forms), 21 Nov 2026
