# Treat a GraphQL answer with errors as a failed read

- Lesson: Before reading `data` from a GitHub GraphQL answer, check `errors`, and treat a missing list (a null `pullRequest`, no `nodes`) as a failed read that stops the gate, never as "no threads".
- Why: GitHub answers a rate-limited or partly failed query with HTTP 200, `errors` and null data, so a script that only read `data` saw no review threads and could pass a PR with open findings.
- Source: #7344 (Greptile Security P1 on bots-verdict.mjs threadsFromGraphql)

Related: [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
