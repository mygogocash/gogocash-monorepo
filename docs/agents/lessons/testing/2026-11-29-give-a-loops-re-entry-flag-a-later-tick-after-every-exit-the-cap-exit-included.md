# Give a loop's re-entry flag a later tick after every exit, the cap exit included

- Lesson: Give a loop's re-entry flag a later tick after every exit of the loop (empty, throw and cap), on one service instance, not on a fresh one per tick.
- Why: Steps 73 and 74 covered the empty and throw exits, but a release that misses the cap of 20 passed all 60 steps until a two-tick step on 21 rows was added (#6403 Part 3, slice C, fix 1).
- Source: #7201 (`notes/reviews/6403-p3-outbox-local-fix1-0f85ec5.md`)
