# Route partner money in and request guards to the strict review

- Lesson: A review route's word list must name the code that takes money in and the code that lets requests in: partner, ingest, postback, conversion, FX, guards, API keys, credentials, JWT strategies and middleware, not only wallet, auth and payout.
- Why: Partner ingest drives wallet credits and a guard decides who gets in, yet files like `partner-credential.guard.ts`, `api-key.guard.ts` and `bot-fx-outage.service.ts` routed to the bots-only review because no listed word matched.
- Source: #7344 (Greptile Security finding on review-route.mjs)

Related: [gogocash-card-delivery skill, section 3a "Bot review gate"](../../../../.claude/skills/gogocash-card-delivery/SKILL.md) and [the scripts README](../../../../.claude/skills/gogocash-card-delivery/scripts/README.md).
