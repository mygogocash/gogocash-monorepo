# Mongoose drops an empty Mixed object, so a contract fixture never stores one

- Lesson: A `Schema.Types.Mixed` field given `{}` on `create` is minimized away: the stored row, and the document's `toObject()`, have no such key, where an in-memory fake keeps `{}`. A store-neutral contract that stores through the port must use a non-empty value for such a field (the real coupon card stores `{ topic: 'coupon' }`, never `{}`), or leave the key out of its exact-keys check.
- Why: #6468 Part 5's first run on a real replica set failed 1 of 377: the coupon-card fixture used `systemVars: {}`, so the created row lacked `system_vars` and `expectExactPortRow` failed, while the fake passed. Production never stores an empty vars object, so nothing a client sees changed.
- Source: #6468 Part 5 (`apps/api/src/support-inbox/support-chat.port.contract.ts`, `insertAutoReply`)
