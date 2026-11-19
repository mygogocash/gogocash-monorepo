# A week date passes an ISO 8601 decorator and reaches the service's own date guard

- Lesson: `@IsISO8601` and `@IsDateString` accept week dates (`2026-W46-4`), ordinal dates (`2026-316`) and the basic form (`20261112`), and `new Date()` reads none of them (it gives an Invalid Date). To record the refusal a service makes behind such a DTO, send `2026-W46-4`. A calendar-impossible `2026-02-30` is no use: V8 reads it as 2 March, so the request goes through as a valid filter. Record the step, then check that the stored answer is the service's message and not the DTO's.
- Why: On #6402 Part 29 the partner-list accept (`refused_at`), the shop-link create (`xtra_valid_from`) and the missing-order list (`from`, `to`) each have a service guard that looked unreachable behind its DTO. `2026-W46-4` reached all four, each with its own 400 text. `from=2026-02-30` came back with all 14 claims.
- Source: #6402 Part 29
