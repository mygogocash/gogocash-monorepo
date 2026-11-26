# Read Jest 30 long-array toEqual diffs from hunk context and + lines

- Lesson: When parsing Jest 30 `toEqual` diffs on long id arrays, read the received order from the hunk's common context lines and `+` lines after `@@ ... @@` instead of waiting for `[`.
- Why: Jest 30 can format long array mismatches as unified diff hunks with no opening bracket, causing parsers waiting for `[` to capture nothing.
- Source: #6984 (`notes/reviews/6984-15b2bcf.md`)
