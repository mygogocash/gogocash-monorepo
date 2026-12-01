# Judge a renamed file by its old path too when routing a PR on its paths

- Lesson: Any check that reads a PR's changed paths from the GitHub files API must keep `previous_filename` as well as `filename`, as `scripts/risk-tier.mjs` already does.
- Why: A rename lists only the new path in `filename`, so moving a founder-locked money or sign-in file to a neutral folder would otherwise route the PR away from the Opus review.
- Source: #7344 (Greptile P1 on review-route.mjs prFiles)

Related: [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
