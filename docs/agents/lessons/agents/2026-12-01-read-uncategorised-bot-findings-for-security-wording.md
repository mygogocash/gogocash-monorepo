# Read bot findings that carry no category for security wording

- Lesson: When a review gate escalates security findings, read Qodo comments and CodeRabbit's old-format comments for security or privacy wording, since neither carries a category field; a false hit only costs an Opus review.
- Why: Treating them as never security let a Qodo "Action required" security finding become a plain FAIL that a fix agent could resolve, skipping the Opus review the gate promises.
- Source: #7344 (Greptile P2 on bots-verdict.mjs classifyFinding)
- See: [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
