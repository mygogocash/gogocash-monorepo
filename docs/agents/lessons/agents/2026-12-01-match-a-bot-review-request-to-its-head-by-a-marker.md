# Match a bot review request to its head by a marker, not by dates

- Lesson: When a script asks a review bot to review a PR head, put the full head sha in the request comment and check for that marker before asking again.
- Why: A commit's date is when it was made, not when it was pushed, so a commit made before an earlier request but pushed after it looked already requested and never got its review.
- Source: #7344 (Greptile P2 on bots-verdict.mjs triggerGreptileOnce)

Related: [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
