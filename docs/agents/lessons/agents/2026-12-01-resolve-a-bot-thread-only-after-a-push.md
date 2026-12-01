# Resolve a bot thread only after a push, and never a security one

- Lesson: A script that lets an agent resolve a bot review thread refuses while the PR head is still the commit the finding was made on, and refuses for a security finding, which gets a reply and stays open for the founder.
- Why: The bot gate skips resolved threads whatever the head, so an interrupted or careless fix round could hide a finding it never fixed.
- Source: #7344 (CodeRabbit architecture note on bots-verdict.mjs --resolve)

Related: [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
