# Call the transaction port through its field so tx-sites resolves the run

- Lesson: Write `this.transactions.run(...)`, never `const transactions = this.transactions; transactions.run(...)`. The transaction inventory resolves only the field form: with the local alias, `npm run audit:transaction-inventory -w gogocash-api` wrote the site as a `wrapper-caller` via `run`, with `unresolved: true` and the port call left as `this.accounts.changeAdminPassword`. With the field form it wrote an `opening` via `TransactionPort.run` with `AdminAccountsPort.changeAdminPassword`, like the other moved services. An optional field narrows after `if (!this.transactions) throw ...`, so the alias is not needed.
- Why: A tx-sites row is a moved transaction's evidence. An unresolved row reads as a transaction the scanner lost.
- Source: #7108
