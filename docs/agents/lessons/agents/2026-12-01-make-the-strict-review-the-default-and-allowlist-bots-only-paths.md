# Make the strict review the default and allowlist the bots-only paths

- Lesson: A review router that sends some PRs to a lighter review starts from the strict review and lets a PR go light only when every file is on a short allowlist (docs, tests, copy, styles, the UI kit) and no other check fires; widen the allowlist one justified entry at a time.
- Why: Adding risky paths one review finding at a time kept missing some (CSP, `main.ts`, the admin API, the admin proxy, backup scripts), each a route to a bots-only merge.
- Source: #7344 (Greptile Security P2 "Security files route to bots" and the coordinator's call to invert the router)

Related: [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
