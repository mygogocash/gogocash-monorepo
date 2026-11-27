# Pass --shards 1 to mongo-specs.mjs plan and expect multi-module hits

- Lesson: Run `node scripts/ci/mongo-specs.mjs plan --mode affected --base origin/main --shards 1` (required); the earlier lesson `2026-11-26-a-port-move-breaks-specs-outside-the-module.md` omitted `--shards 1` and undercounted outside specs (9 of 12 were outside `src/partner`, not 1).
- Why: Without `--shards 1`, `mongo-specs.mjs plan` refuses to run, and `quest-outbox` was only 1 of 9 affected specs outside `src/partner` on #6903.
- Source: #6903 (`notes/reviews/6903-149e994-delta.md` N1, `notes/lessons-inbox.md`)
