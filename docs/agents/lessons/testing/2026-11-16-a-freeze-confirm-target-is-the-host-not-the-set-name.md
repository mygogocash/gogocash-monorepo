# A freeze confirm target is the host, not the set name

- Lesson: `--confirm-target` for `freeze-runner.mjs` must match a host in the URI. Do not accept the replica set name on its own. Dev, staging and production all use `rs0`.
- Why: Confirming `rs0` passes for every environment. A preview command with a production `FREEZE_MONGO_URI` still exported would step production down.
- Source: #6603
