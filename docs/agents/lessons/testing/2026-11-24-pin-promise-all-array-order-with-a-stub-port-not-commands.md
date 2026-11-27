# Pin Promise.all return array order with a stub-port call log, not commands order

- Lesson: Do not assume a `Promise.all` of a Mongoose `find` and `countDocuments` sends commands in array order or that a recording's `commands` effect pins the return array order; pin it with a stub-port call-order test or an adapter "calls its model before it awaits" spec.
- Why: On `main` (recording 300 of #6880), Mongoose's internal awaits send `countDocuments`'s `aggregate` first regardless of array order, so swapping the list's page and total (mutants Q1/O1/O4/V3 on #6984) passed all 377 recorded steps.
- Source: #6984 (`notes/reviews/6984-7572afc.md`, `notes/reviews/6984-7572afc-firstpass.md`, `notes/reviews/6984-7572afc-firstpass-b.md`)
