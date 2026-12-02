# Pin the `_id` clause of each fenced write with its own neighbour row

- Lesson: When one function sends several compare-and-set writes on the same row (a freeze that needs a field absent, a completion that needs it equal), seed one neighbour row per write shape. Each neighbour matches every other clause of one filter, shares the target's payout key text and is inserted first, so a filter that loses `_id` lands on it and changes the recorded rows. A single neighbour cannot match a filter that needs the field absent and one that needs it present.
- Why: In the legacy purchase writer the freeze filter requires `legacy_point_amount: { $exists: false }` and the completion filter requires `legacy_point_amount: <amount>`. A neighbour without the amount pins the freeze and hold writes; only a second neighbour with the amount pins the completion write.
- Source: #7390 (#6403 Part 15, PR A; `apps/api/src/tasks/legacy-purchase.recorded.mongo.spec.ts`)
