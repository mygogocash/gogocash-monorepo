# Refuse every branch of a kind-pair CHECK

- Lesson: For every kind-and-value pair CHECK, write a refused row for each shape: a kind set with no value, a value with no kind, an unknown kind, and kind `null` with a value. Reading a valid row back pins none of those branches. Run a `CHECK (TRUE)` mutant per constraint and expect `23514` plus that constraint name, with the row count unchanged.
- Why: On #7222, 8 of 14 CHECK constraints could be replaced by `CHECK (TRUE)` with all 18 tests green, because the spec only stored valid marker rows.
- Source: #7222
