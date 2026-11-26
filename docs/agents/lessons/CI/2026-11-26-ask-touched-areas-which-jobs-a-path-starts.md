# Ask touched-areas which jobs a path starts

- Lesson: To prove which CI jobs a set of paths starts, run `node scripts/ci/touched-areas.mjs --json` on those paths. Its lists are pinned equal to `ci.yml`'s path filters. A main push filters by diff too, so a docs-only push does not start the code jobs.
- Why: #7016's binding review used that command, and a docs-only push of `9f86495fb` started none of the code lanes.
- Source: #7016 (`notes/reviews/7016-b870ba5.md`)
