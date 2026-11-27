# Pin Dates in a port contract and compare stored rows in extended JSON

- Lesson: When a port answers plain rows, store a row with a Date field in its contract and assert `toBeInstanceOf(Date)` on every row the port answers; give the in-memory stand-in a clone that keeps Dates, not a JSON round trip, and add no string-to-Date helper in the service. Compare stored rows in extended JSON (`{ $oid }`, `{ $date }`), never rows normalised to hex and ISO strings, so an id written as a hex string on a Mixed path stays visible.
- Why: On #6925 mutant T2 (every Date answered as an ISO string) passed every suite, because the contract's users had no Date, the stand-in cloned through JSON and the service's `asDate` turned the string back. The MongoDB harness's `normalize()` also let a hex `user_id` on four Mixed paths pass on both stores (W4, W5, W8, W9, W10).
- Source: #6925
