# Probe non-text ObjectId shapes when a port answers String(id) and parses back

- Lesson: When a port answers ids as `String(x)` and the adapter parses them back with `new Types.ObjectId(...)`, probe Mongoose's cast for non-text shapes too: `castObjectId` accepts a subdocument's `_id`, whereas `String(obj)` turns into `'[object Object]'` and throws a `BSONError`.
- Why: In #6876, `main` counted a raw-written ledger row whose `user_id` was `{ _id: ObjectId }`, while the port failed the summary with a 500.
- Source: #6876 (6876-b2cfee7.md), 23 Nov 2026
