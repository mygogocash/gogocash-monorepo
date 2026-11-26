# Keep a stored-order contract test on both stores when the service re-sorts rows

- Lesson: When a port promises "stored order" and the service re-sorts its rows, order mutants die only in the contract and fail 0 recorded steps; keep a stored-order contract test on both the fake and MongoDB.
- Why: In the #6877 review, order mutants M6, R-E-sorted, and R-E-idsorted killed 0 of 134 recorded steps and were caught solely by the port contract.
- Source: #6877 (6877-04c79d6.md), 23 Nov 2026
