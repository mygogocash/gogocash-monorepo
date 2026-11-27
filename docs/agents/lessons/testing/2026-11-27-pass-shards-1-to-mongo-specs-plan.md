# Pass --shards 1 to mongo-specs.mjs plan and expect multi-module hits

- Lesson: Run `node scripts/ci/mongo-specs.mjs plan --mode affected --base origin/main --shards 1` after a port move, and replay every listed spec outside the moved module (extending `2026-11-26-a-port-move-breaks-specs-outside-the-module.md`).
- Why: Omitting `--shards 1` causes `mongo-specs.mjs plan` to refuse to run, and `2026-11-26-a-port-move-breaks-specs-outside-the-module.md` undercounted #6903's affected outside specs as 1 when 9 of 12 were outside `src/partner`.
- Source: #6903 (`notes/reviews/6903-149e994-delta.md` N1, `notes/lessons-inbox.md`)
