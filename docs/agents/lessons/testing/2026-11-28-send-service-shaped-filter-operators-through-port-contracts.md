# Send production filter operators with decoys through port contracts

- Lesson: When a port accepts filters built by its services, send those production operators (`$gte`, `$exists`, `null`, `$or` precedence) with decoys through the contract rather than hand-simplified equality filters.
- Why: Hand-simplified contract filters on `#6908` left `$gte`, `$exists`, `null`, and `$or` precedence unpinned on both stores (`V02`, `V03`, `V09`, and `F03` survived).
- Source: #6908 (`notes/reviews/6908-430caf2.md`)
