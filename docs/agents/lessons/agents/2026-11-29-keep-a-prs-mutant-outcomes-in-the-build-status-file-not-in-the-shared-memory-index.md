# Keep a PR's mutant outcomes in the build status file, not in the shared memory index

- Lesson: Keep a PR's mutant outcomes in the build status JSON, not in the shared auto-memory index, which every later session on the repo loads.
- Why: The #7185 re-check started with "M25 dies on the offer row" already in its memory index.
- Source: #7185 (`notes/reviews/7185-a9c4b7c.md`)
