# Bind a review verdict to the route of the head it judged

- Lesson: When a PR's review route (bots or Opus) and its verdict are read at different times, route again on the files of the head that the verdict covers, and treat a head that moved in between as not reviewed.
- Why: A push that adds a money path after the first route would otherwise pass on the bots alone, because the verdict only checks that the bots reviewed the new head.
- Source: #7344 (Greptile P2 on the card workflows' review step)

Related: [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
