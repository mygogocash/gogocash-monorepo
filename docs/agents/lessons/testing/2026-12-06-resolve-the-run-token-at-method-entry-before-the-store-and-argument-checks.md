# Resolve a run's token at method entry, before the optional-store and argument checks

- Lesson: An adapter method that takes a transaction token calls `mongoSessionOf(tx)` as its first statement, before it looks up an optional model, validates its arguments or builds a query. Pin each order with a spoiled token on a port without the store and with a mismatched document, and pin the argument refusal against a store that fails every read.
- Why: On #8032 `findLine` and `createLineOnce` resolved the line model (and `createLineOnce` its identity check) before the token, so after a duplicate key a caller that caught `DuplicateKeyError` outside the run received the missing-store or identity-mismatch error instead. The identity-mismatch case also passed when the adapter read the line first, because only a healthy store was used; a store that fails every read shows the order.
- Source: #8032 fix round 2
