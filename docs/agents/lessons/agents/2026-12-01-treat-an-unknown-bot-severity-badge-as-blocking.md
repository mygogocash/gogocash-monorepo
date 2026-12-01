# Treat an unknown bot severity badge as blocking

- Lesson: A merge gate that reads a review bot's severity must list the badges it knows and treat any other badge, or none, as blocking.
- Why: Reading "not the blocking badge" as low lets a renamed or new blocking badge pass silently.
- Source: #7344 (Greptile P2 on bots-verdict.mjs, Qodo branch)

Related: [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
