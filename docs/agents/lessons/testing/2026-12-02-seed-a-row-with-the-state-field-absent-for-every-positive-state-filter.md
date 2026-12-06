# Seed a row with the state field absent for every positive state filter

- Lesson: When a store method filters on a positive stored state (`verified: false`, `status: 'issued'`), add a miss case that seeds an otherwise eligible row with that field absent, and another with it `null`, and assert a null answer and unchanged storage on both legs. Refusing only the opposite valid state (`verified: true`, `status: 'consumed'`) is not enough.
- Why: In #7385 a filter widened to `{ $ne: true }` or `{ $ne: 'consumed' }` passed every answer in the contracts, because every seeded row stored the state, and only the recordings' commands failed it. A row that never stored the state matches the widened filter and not the strict one.
- Source: #7385
