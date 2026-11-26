# The recorded command log misses a session and a transaction

- Lesson: The recorded command log drops `lsid` and `txnNumber` and ignores `commitTransaction`, so a session or transaction added to a moved call passes every recorded step. Run `src/audit` for every session mutant.
- Why: The call-site shard and the transaction inventory are what catch a session wrapped around a moved call. Recorded steps stay green because those fields never land in the log.
- Source: #6903 A16
