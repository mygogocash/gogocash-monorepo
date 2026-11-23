# Start the pinned mongod and run rs-init.cjs with NODE_PATH for standalone TTL runs

- Lesson: When using helper scripts like `ttl-runs.sh` and `rs-init.cjs` that lack a `mongod` starter, start the pinned `mongod` (`PINNED_MONGOD_SHA256`) with `--replSet rs0 --setParameter ttlMonitorSleepSecs=1`, run `rs-init.cjs` with `NODE_PATH=<tree>/node_modules`, stop by PID, and pass literal absolute paths to `rm`.
- Why: In #6893, the first TTL run failed all 30 tests because no replica set had been initiated, and the `rm` guard refused `$var` paths.
- Source: #6893 (6893-d4be4b7.md), 23 Nov 2026
