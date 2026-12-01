# Read every bot finding for security wording, whatever its category

- Lesson: When a review gate escalates security findings, read every bot finding's prose in full (outside fenced code), inline threads and review-body lines alike, for security, privacy, money or access-control wording, alongside any category or badge the bot gave it; a false hit only costs an Opus review.
- Why: Qodo and CodeRabbit's old format carry no category, and CodeRabbit can file "SQL injection" under Error Handling or "XSS; CWE-79" under Functional Correctness, so trusting the category let a security finding become a plain Minor or FAIL that a fix agent could resolve, skipping the Opus review the gate promises; review-body lines were cut at 140 characters and never scanned, and "any admin can approve payouts" matched no security word.
- Source: #7344 (Greptile P2 and Greptile Security P2 on bots-verdict.mjs classifyFinding)

Related: [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
