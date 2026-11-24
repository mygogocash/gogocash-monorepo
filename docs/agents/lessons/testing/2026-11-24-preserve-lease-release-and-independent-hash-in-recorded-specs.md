# Record lease release state and independent key hashes in recorded specs

- Lesson: Distinguish released vs held leases in `leaseChanges` (`expires_at - createdAt < ttlMs`) instead of flattening both to `{ $fresh: true }`, and verify masked key hashes with `node:crypto` `createHash('sha256')` over a hand-sorted preimage rather than calling the production hash helper.
- Why: Flattening every server-clock date to `{ $fresh: true }` lets dropped error-path releases pass every row check, and calling the production hash helper lets key-only changes inside it survive except for incidental row-order flips.
- Source: #6970
