# An adapter added before its switch moves no call

- Lesson: When a Part adds a module's MongoDB adapter and its provider but leaves the service on its own commands until a later switch Part, report zero moved calls. The service's call-site shard and its `mongo-feature-inventory.rows.jsonl` row stay as they are; regenerating adds only the adapter's own feature-inventory row. Commands the adapter sends through `model.db.collection(...)` are not model calls, so the adapter gets no call-site shard at all, and the counts move only at the switch, when the service's row loses them.
- Why: #6465 Part 7b's adapter holds all 14 mint reservation commands, yet `npm run audit:call-sites -w gogocash-api` changed no shard, and `audit:mongo-feature-inventory` added one row (1 raw-driver handle, 5 find-and-update) while `involve.service.ts` kept its own. Counting the adapter's commands as moved would report 14 calls that still run in the service.
- Source: #6465 Part 7b
