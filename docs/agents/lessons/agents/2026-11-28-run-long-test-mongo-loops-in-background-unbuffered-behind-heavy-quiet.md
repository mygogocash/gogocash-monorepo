# Run multi-step test:mongo loops in the background with unbuffered output behind HEAVY_QUIET

- Lesson: Start long loops of sequential `test:mongo` runs in the background with unbuffered output (`python3 -u`) instead of foreground calls that can hit the 600 s tool limit waiting behind a `HEAVY_QUIET` lock.
- Why: A `HEAVY_QUIET` run takes every `heavy1` slot; `#6907`'s solo-step loop waited 780 s for its first slot behind `h6905(quiet)` and buffered output until completion.
- Source: #6907 (`notes/reviews/6907-7adfc08.md`)
