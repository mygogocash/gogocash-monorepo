# A bridged token keeps the attempt, and never calls inTransaction

- Lesson: `mongoTokenFor` reads `session.transaction.isActive` and remembers that attempt object. Do not call `session.inTransaction()`. The driver replaces `session.transaction` on every `startTransaction`, so a token from the previous attempt must fail even when the same session starts again.
- Why: `inTransaction()` returns that same flag, and the property is left out of the driver's published types, so a cleanup looks safe. The GET-writer scan treats `\binTransaction\(` as a transaction opener (`TRANSACTION_OPENER_NAMES`), and a later admin read that reaches the bridge would be classified as a write. A boolean check also revives the previous token, because the session object does not change when the attempt does.
- Source: #6402 Part 1 (`apps/api/src/data-access/transaction.mongo.adapter.ts`, `apps/api/src/audit/outbound-call-inventory.ts`)
