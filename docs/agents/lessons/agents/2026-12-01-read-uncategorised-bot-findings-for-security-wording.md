# Read every bot finding for security wording, whatever its category

- Lesson: When a review gate escalates security findings, read every bot comment's prose (outside fenced code) for security or privacy wording, alongside any category or badge the bot gave it; a false hit only costs an Opus review.
- Why: Qodo and CodeRabbit's old format carry no category, and CodeRabbit can file "SQL injection" under Error Handling or "XSS; CWE-79" under Functional Correctness, so trusting the category let a security finding become a plain Minor or FAIL that a fix agent could resolve, skipping the Opus review the gate promises.
- Source: #7344 (Greptile P2 and Greptile Security P2 on bots-verdict.mjs classifyFinding)
- See: [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
