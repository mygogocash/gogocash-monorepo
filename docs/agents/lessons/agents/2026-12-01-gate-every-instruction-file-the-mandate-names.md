# Gate every instruction file the mandate names, not only CLAUDE.md and AGENTS.md

- Lesson: When a router sends agent-instruction files to the strict review, take the list from what the agents actually load and the mandate tells them to read (CLAUDE.local.md, contribution guides, other agents' files such as GEMINI.md), at any depth, not only the files the repo already has.
- Why: `CLAUDE.local.md` matched the bots-only `**/*.md` rule, so a PR adding one line to it could merge on the bots alone and then steer every Claude session on main, since Claude Code loads it on its own.
- Source: #7344 (Greptile security P1 "Plant agent instructions past review" on review-route.mjs GATE_GLOBS); see [gogocash-card-delivery skill, section 3a](../../../../.claude/skills/gogocash-card-delivery/SKILL.md).
