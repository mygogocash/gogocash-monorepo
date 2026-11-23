# Rewrite filter character classes to each engine twin in addition to dropping the clause

- Lesson: Besides dropping a filter clause, rewrite its character class to each alternative a port could carry (JavaScript twin, `(*UCP)`, `$trim`, libc `iswspace`) and state which rewrites the seeded member kills.
- Why: In #6846, step 150c (`U+00A0`) killed the JavaScript twin and `(*UCP)` rewrites while surviving a glibc-like rewrite that flipped 17 of 27 class steps.
- Source: #6846 (6846-e2208cd-r4.md), 23 Nov 2026
