# Test later-of(pointTime, now) cut-offs with points before the cut-off and now after it

- Lesson: When a query uses `laterOf(pointTime, now)` as a cut-off, seed a step where `pointTime` precedes the cut-off and `now` is after it.
- Why: With a frozen clock and points only 30 s old, no step on #6905 told the two instants apart (OWN2 and OWN2b survived every answer).
- Source: #6905 (`notes/reviews/6905-d26193a.md`)
