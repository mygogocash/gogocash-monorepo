# Optional chaining on a call skips the awaited work in its arguments

- Lesson: Never put a write inside the arguments of an optional call (`trail?.moved('x', await move())`): when `trail` is undefined the whole call short-circuits and `move()` never runs. Run the write into a variable first, then record it (`const ids = await move(); trail?.moved('x', ids);`). When a spec calls a merge mover directly, pass the `MemberMergeTrail` the frame always passes, or the mover silently skips those moves.
- Why: In #5862 X1 a real-Mongo spec called the ledger mover without a trail; `walletadjustments`, `payout_records` and the MyCashback links were never moved, and only the ledger check ("the closed account still holds walletadjustments") showed it. The MyCashback links have no ledger check behind them.
- Source: #5862 (X1)
