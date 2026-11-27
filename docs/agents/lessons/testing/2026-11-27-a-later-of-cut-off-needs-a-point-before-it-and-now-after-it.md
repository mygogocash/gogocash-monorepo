# A later-of cut-off needs a step with the point before it and now after it

- Lesson: When code compares the later of a row's own time and now against a cut-off, every step whose row time is now, or a few seconds before it, answers the same with either instant. Add a step whose row time is before the cut-off while now is after it, at each site that uses the instant. When a query and a transaction both use it, also add one step where only the query sees the closed cut-off and one where only the transaction does, by changing the row between the two reads.
- Why: On #6905 every recorded refresh passed now, or a point 30 s older, so `questRefreshGraceInstant` (the #4940 fix: judge grace at the later of the point's time and now) survived every answer at both sites. Steps 91 to 93 refresh a 2026-11-13 point on 2026-11-15 against a 2026-11-14 grace: the mutant at both sites dies on 91 to 93, the query site alone on 93, and the transaction site alone on 92.
- Source: #6905
