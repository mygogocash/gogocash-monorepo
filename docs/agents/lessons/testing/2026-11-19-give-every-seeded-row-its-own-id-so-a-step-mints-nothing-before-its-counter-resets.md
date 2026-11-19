# Give every seeded row its own id, so a recorded step mints nothing before its counter resets

- Lesson: In a recorded spec that freezes ObjectIds (a fixed process part and a counter set to 0 per step), give every fixture row an explicit `_id`, including rows of a second collection (payout rows beside conversions). A row inserted without one gets an id minted from whatever counter value the previous step left, before the step resets it, so the recording depends on the order the steps ran. Check with the step run alone or with `jest --randomize --seed=<n>` over a few seeds.
- Why: In #6403 Part 2b-2 the first recordings held payout rows whose `_id`s (`...303000001`, `...303000002`) came from the counter the step before had left at 0, minted inside `resetTo`. They replayed in file order only. With explicit ids the 15 steps passed 30 of 30 under three random orders.
- Source: #6817 (#6403 Part 2b-2: `apps/api/src/point/daily-points-cash-half.recorded.mongo.spec.ts`)
