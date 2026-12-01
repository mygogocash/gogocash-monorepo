# Route migrations and data access to the strict review

- Lesson: A review route sends database migrations, `.sql` and schema files, migration scripts and the data-access layer to the strict review by path, in the route's own rules, not by hoping their names hold a money or sign-in word.
- Why: Half of `apps/api/src/data-access/postgres/migrations/` (for example `0005_core_users.sql`) and two thirds of `data-access/` routed to the bots-only review, though a bad migration can lose or expose data; `.coderabbit.yaml` named migrations as high risk only in prose.
- Source: #7344 (Greptile Security P2 on review-route.mjs)

Related: [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
