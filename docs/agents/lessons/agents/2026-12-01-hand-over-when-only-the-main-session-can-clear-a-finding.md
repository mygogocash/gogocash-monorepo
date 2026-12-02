# Hand over when only the main session can clear a finding

- Lesson: When a review loop's agents may not close a finding themselves, end the loop on the first repeat of that verdict after a fix and hand over to the session that can close it, instead of spending more review rounds.
- Why: Fix agents may no longer resolve a blocking bot thread, so a fixed CodeRabbit Major stayed open and every further bots round in `card-build.js`, `card-finish.js` and `card-fix.js` failed on it again until the round cap.
- Source: #7344 (CodeRabbit Major "A fixed blocking finding can fail the next automatic review" and the coordinator's call); see [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md).
