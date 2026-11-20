# Mutate adapters on the fake contract first and batch Mongo contract with command spec

- Lesson: Mutate a port adapter first through the fake contract with plain `npm test` (~3 s/mutant), then run MongoDB-only adapter mutants with the command spec and real-MongoDB contract in one `test:mongo` call (~12 s/mutant) and the fake contract in a second, checking each pattern matches once with an equivalent-rewrite control and `finally` restore.
- Why: On #6818, 26 of 32 adapter mutants died in the fake contract while MongoDB-only behaviors needed the adapter-pin spec; on #6827, unverified patterns risked silent no-ops or skipped restores on crash.
- Source: #6818 (6818-06ae61f-firstpass), #6827 (6827-1878a89-firstpass)
