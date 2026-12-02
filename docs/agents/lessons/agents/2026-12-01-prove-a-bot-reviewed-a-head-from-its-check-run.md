# Prove a bot reviewed a head from its check run, not from its comment text

- Lesson: To decide which commit a review bot covered, require server-set proof on that exact head (the bot app's own finished check run, or its PR review's commit_id), read a marker in its comment only from the bot's own footer line, and treat copies that disagree as unreadable.
- Why: Bot comment bodies quote PR titles, descriptions, commit titles and their own findings, so the first marker can be a forged one naming a head no bot reviewed; Greptile's own summary on #7344 quoted "Last reviewed commit" twice above its real footer, and CodeRabbit posts no PR review on most heads it covers.
- Source: #7344 (Greptile security P1 "Forged markers fake a bot-reviewed head" on bots-verdict.mjs); see [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
