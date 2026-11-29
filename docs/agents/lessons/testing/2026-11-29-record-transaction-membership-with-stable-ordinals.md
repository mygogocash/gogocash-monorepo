# Record transaction membership with stable ordinals

- Lesson: Assign each `commandStarted` pair of `lsid` and `txnNumber` a per-step ordinal when `autocommit` is `false`. Store the ordinal with the data commands and their `commitTransaction` or `abortTransaction`, and omit the raw IDs. Check the committed rows on a second connection.
- Why: The legal-documents acceptance sends three writes in one transaction. The refusal on the last write records all three on ordinal 1 followed by its abort and an empty committed row diff. Decline sends its insert outside a transaction. The same ordinal is reproducible across runs and shows whether a write leaves the transaction.
- Source: #6396 Part 8, PR A
