# A rate jump guard measures from the last stored table, not from the cache it serves

- Lesson: When a guard refuses a rate for moving too far from the last good table, measure from the table you stored as last good (and do not store the table that refused a rate), not from the in-memory cache that serves callers. Bound the reference by the same age limit as the fallback, so a real move is accepted once that table ages out. Also check every spec fixture that answers one table for every base: a guard on the THB table refuses `{ THB: 36.5, USD: 1 }`, and a fixture in a founder-locked folder can only change in the locked PR.
- Why: In #5862 the served cache holds the table with the refused rate left out, so measuring from it would let the same bad rate in ten minutes later. And `withdraw/withdraw.service.spec.ts` feeds every base `{ THB: 36.5, USD: 1 }` (1 THB = 1 USD), so banding the THB table had to wait for the founder-locked PR.
- Source: #5862 (F-M3)
