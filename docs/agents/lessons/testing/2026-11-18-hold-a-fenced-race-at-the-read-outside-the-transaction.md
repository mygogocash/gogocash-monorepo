# Hold a fenced race at the read outside the transaction

- Lesson: To force two callers of a `PolicyIntegrityFenceService` mutation to overlap, hold each one after a read it makes outside the transaction (the cleanup's pending read), with a two-party barrier on a port stand-in, and assert both arrived. Do not put the barrier inside the run: each run's first write is the integrity epoch, so a second run's epoch write conflicts and is retried until the first run commits, and the two are never inside their runs at once.
- Why: The #6773 service race tests left the overlap to chance, and their lost-update mutants failed in only 3 or 4 of 7 runs. On #6462 Part 5, with the barrier at the pending read, each race test passed 40 of 40 rounds under `HEAVY_QUIET=1` with delays of 0, 2 and 5 ms. Each race mutant (a lost update, a fail mark without its fence, a claim that skips the registry) failed 40 of 40 rounds.
- Source: #6462 Part 5
