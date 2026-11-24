# Probe every Unicode scalar value on the real server before claiming a value pins a class

- Lesson: To prove whether one seeded value pins an entire character class, store every Unicode scalar value one per row on the real server, extract each engine's matching class from a query, and run each clause mutant against one route step per member.
- Why: In #6846, scanning all 1,112,064 rows in 6 seconds gave the exact `(*UCP)` and `$trim` classes and proved `U+00A0` is the member every Unicode-aware rewrite flips.
- Source: #6846 (6846-e2208cd-r4.md), 23 Nov 2026
