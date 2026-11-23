# Prepare decides need-suites without reading the ledger

- Lesson: The prepare phase prints need-suites from the account table and the counters only. Gate the ledger read on phase review.
- Why: Prepare has no issues read permission, so a ledger requirement prints NO VERDICT (error: ledger) and the paid path never reaches the model. The test prepare without ledger files still asks for suites fails if that gate moves.
- Source: #6969
