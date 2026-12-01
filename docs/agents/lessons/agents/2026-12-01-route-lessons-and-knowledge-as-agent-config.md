# Route lessons and knowledge as agent config

- Lesson: Files that later agents read as rules (`knowledge/**`, which `AGENTS.md` is built from, and `docs/agents/**` with the lessons) belong on the strict review's agent-config list, not on a docs allowlist.
- Why: A PR that only rewrote a lesson or a knowledge file could merge on bot review alone and change what every later agent run trusts, including reviews of money code.
- Source: #7344 (Greptile Security P2 "Agent instruction files dodge gate")

Related: [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
