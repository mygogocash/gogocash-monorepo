# Read a bot's status cell, not the whole table row

- Lesson: When parsing a bot's status table, split the row into cells, match the check by its name cell, and count only an explicit Passed in the status cell as passed; anything else is not passed.
- Why: CodeRabbit renders pre-merge status as an image whose alt text is "Warning", so a row-wide search for emoji or "fail" missed a not-passed money check (the bots could PASS), and a passed row whose explanation said "fails" read as failed.
- Source: #7344 (CodeRabbit review of bots-verdict.mjs preMergeFindings)
- See: [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
