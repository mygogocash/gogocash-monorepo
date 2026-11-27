# Flip one adapter query to prove a hand-built test module runs the real adapter

- Lesson: To prove a hand-built test module executes the real adapter rather than a stand-in, flip one query in the adapter (such as a sort) and re-run the spec.
- Why: The single-query flip takes about 10 seconds and confirms real adapter execution (`#6897` failed 12 of 58 tests on the flipped sort).
- Source: #6897 (`notes/reviews/6897-f493d77.md`)
