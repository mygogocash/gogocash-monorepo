# Involve small P3: foreign reads stay in the retention adapter

### 2026-11-22 — Involve small P3: foreign reads stay in the retention adapter

- Lesson: Keep User, Offer, and Conversion reads inside `MongoMintLedgerRetentionAdapter`; `MintLedgerRetentionService` should depend only on `MintLedgerRetentionPort`.
- Why: Moving those models back into the service passes typecheck but breaks the data-access layer and diverges from recorded cron command order (#6398 Part 3).
- Source: #6398 Part 3 (`mint-ledger-retention` port move)