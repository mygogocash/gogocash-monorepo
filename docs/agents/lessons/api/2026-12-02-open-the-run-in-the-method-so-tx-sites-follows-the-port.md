# Open the run in the method so tx-sites follows the port

- Lesson: In a moved service, write `if (!this.transactions) throw ...; await this.transactions.run(async (tx) => ...)` in each method that changes data. Do not use a private `inTransaction(work)` wrapper. `npm run audit:transaction-inventory -w gogocash-api` reads a port call with the token through the port's MongoDB adapter only inside a `TransactionPort.run` callback. With the wrapper, the three admin role changes were `wrapper-caller` rows with no models and `unresolved: true`. With the direct run, they were `opening` rows via `TransactionPort.run` that named the adapter's model.
- Why: A tx-sites row is the evidence for a moved transaction. A row with no model reads as a transaction the scanner lost. See also `2026-11-27-call-the-transaction-port-through-its-field-so-tx-sites-resolves-the-run.md` (#7108), which covers a local alias.
- Source: #6402 Part 18 (admin/roles)
