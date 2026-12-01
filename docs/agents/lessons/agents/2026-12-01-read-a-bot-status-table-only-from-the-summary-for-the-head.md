# Read a bot's status table only from the summary for the head

- Lesson: A gate that reads a bot's status table (such as CodeRabbit's pre-merge checks) must first check that the summary holding it names the exact head; a review on the head with a summary for an older commit is a wait, not a pass.
- Why: Coverage could come from a CodeRabbit review on the head while the walkthrough still held the previous commit's table, so a stale Passed row could pass a head whose own checks never ran; #7330's walkthrough lagged its head this way.
- Source: #7344 (CodeRabbit review body on 8f0105b8); see [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
