# A runner-size trial keeps its delta, not its absolute times

- Lesson: A runner-size trial measured before main changes the job's install path keeps its size delta and loses its absolute times. Re-measure on current main before you quote before-and-after seconds.
- Why: #7037's trial was measured before #7040 put a clean `npm ci` in every `ci.yml` job, so the absolute seconds no longer described main.
- Source: #7037 (`notes/reviews/7037-c31a5a7.md`)
