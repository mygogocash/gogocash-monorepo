# A folder sweep misses composites the folder calls

- Lesson: A test that sweeps one folder misses what the folder calls. `.depot` jobs can `uses: ./` any local composite, and a kept rollback composite with unguarded caches sits in `.github/actions`.
- Why: #7017's first pass found a kept rollback composite with unguarded caches under `.github/actions`.
- Source: #7017 (`notes/reviews/7017-7ce4d59-firstpass.md`)
