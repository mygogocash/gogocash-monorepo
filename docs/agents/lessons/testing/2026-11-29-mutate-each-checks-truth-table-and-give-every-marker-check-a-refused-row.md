# Mutate each CHECK's truth table, and give every kind or marker CHECK a refused row

- Lesson: In a DDL review, run a `CHECK (TRUE)` mutant per constraint and mutate each kind or marker CHECK's truth table (ELSE TRUE, each WHEN to TRUE, each conjunct dropped), not only whole-CHECK drops. For a kind-and-value pair, write the refusals for all three shapes (kind set with no value, value with no kind, unknown kind), and give every marker CHECK a refused row (marker false with a value, and a value with the marker true), because reading valid rows back pins none of them.
- Why: In #7217 all 10 whole-CHECK drops died while 29 vocabulary, branch and conjunct loosenings survived. In #7222, 8 of 14 CHECKs could be replaced by `CHECK (TRUE)` with all 18 tests green; in #7227, 12 of 48 CHECKs survived `CHECK (TRUE)` with the suite green.
- Source: #7217 (`notes/reviews/7217-d9ef598.md`); also #7222 and #7227
