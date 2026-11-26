# Depot bake applies no-cache after every set

- Lesson: `depot bake` applies `--no-cache` as the override `*.no-cache=true` after every `--set`. Neither a `set:` override nor `no-cache = false` in the bake file turns it back off.
- Why: #7031's review found that a later set cannot undo the flag.
- Source: #7031 (`notes/reviews/7031-b596eb2-firstpass.md`)
