# Sort a cast projection by the input column

- Lesson: When projecting a number as text, give it a distinct alias or qualify the source column in `ORDER BY`.
- Why: The #7212 test's bare `ORDER BY row_id` resolved to the text output alias and sorted the identity lexically.
- Source: #7212
