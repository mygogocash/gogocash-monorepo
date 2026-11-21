# Compare translateCopy at base and at head

- Lesson: To prove an overlay-key removal dropped no live translation, compare translateCopy for Thai and Vietnamese at base and at head for every string literal in surviving source.
- Why: On #6838, 0 of 16,091 literals changed, while a grep for the removed English returned only admin, API, and substring hits.
- Source: #6838 (overlay keys), 21 Nov 2026
