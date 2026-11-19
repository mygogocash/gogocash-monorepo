# Do not name a script variable N when running under heavy1

- Lesson: Never read or pass a shell variable named `N` in scripts executed under `heavy1`; use a distinct name such as `RUNS`.
- Why: `heavy1` exports `N=${HEAVY_SLOTS:-3}`, which overwrote `N=1` and made a `#6807` smoke test run 3 iterations.
- Source: #6807 (6807-645b496-firstpass)
