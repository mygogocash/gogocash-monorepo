# Read every bot review on the head, not only the last

- Lesson: A gate that reads findings from a bot's review bodies must read every review that bot posted on the exact head, not only the latest one.
- Why: CodeRabbit posted three reviews on one head of #7342 with the findings only in the first, so reading the last review let a Major in a review body pass as nothing open.
- Source: #7344 (CodeRabbit Major on bots-verdict.mjs; seen on #7342 at 2bb4357c); see [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
