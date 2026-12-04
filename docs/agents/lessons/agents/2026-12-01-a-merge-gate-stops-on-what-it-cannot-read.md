# A merge gate stops on what it cannot read

- Lesson: A gate that merges on parsed bot output must also stop on everything it does not parse: an open thread a person or another app started, a person's change request, and a bot body in a layout it has no parser for. Send those to the strict review instead of reading them as nothing.
- Why: `bots-verdict.mjs` skipped threads it could not classify, never read review states, and read CodeRabbit review bodies only in one line layout, so a person's open objection or a Major listed outside the diff could still give PASS.
- Source: #7344 (Qodo "A person's open review comments do not stop a bots merge" and "Major findings outside the diff can still merge"); see [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md).
