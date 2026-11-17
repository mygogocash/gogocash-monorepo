# Test caller-owned withTransaction before adopting mongoTokenFor

- Lesson: Before a legacy caller uses `mongoTokenFor`, test the caller-owned `withTransaction` with a swallowed duplicate error and with a second token bridged in the same attempt; only `TransactionPort.run` plus the token entry and an adapter's `duplicateIn` stop the 251 retry loop.
- Why: On `#6664` and `#6668`, `withTransaction` re-ran a writer that swallowed a store error (and a second bridged token in the same attempt) on error 251 up to the probe cap on both `main` and the PR, because `run` ends after one attempt while the bridge keeps only per-token poison.
- Source: #6664, #6668
