# Check a list an endpoint will not page against one that does

- Lesson: When an endpoint takes no paging (the ccr `review_threads` route ignores `per_page` and `page`), read a paged list that should match it (every review comment that starts a thread) and fail when any item is missing.
- Why: A short read of review threads looks the same as a PR with no open findings, so a truncated answer would let the bot gate pass.
- Source: #7344 (Greptile Security P2 on bots-verdict.mjs readThreadsCcr)

Related: [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
