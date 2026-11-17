# RESET ALL before COMMIT closes session leaks that text matching cannot see

- Lesson: A session setting changed inside a pooled transaction cannot be caught by reading statement text: a bound or cast `false`, a quoted `"set_config"`, a `DO` block or a database function all set one. Send `RESET ALL` inside the transaction, after the callback returns and before COMMIT. For one cheap statement it returns every setting the session changed to the connection's reset values, keeps startup parameters and role or database settings, and reaches the same server connection behind a transaction-mode pooler. A rollback needs no reset, because PostgreSQL undoes a setting changed in an aborted transaction. `RESET ALL` does not reset `role` and does not release advisory locks.
- Why: In #6695, 14 spellings set a session value past both the text guard and the `now()` backstop, and the pooled connection kept the value for the next transaction.
- Source: #6408 N1b (from #6695's review)
