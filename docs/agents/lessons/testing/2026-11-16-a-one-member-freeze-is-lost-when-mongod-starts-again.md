# A one-member freeze is lost when mongod starts again

- Lesson: `freeze-runner.mjs` holds a one-member step-down with replSetFreeze and renews it. A new `topologyVersion.processId`, or an uptime that went backwards, means the hold is gone: report that and exit. Do not freeze the new process. The pid can stay the same when the start command execs mongod.
- Why: replSetFreeze lives in that process. Production's start command execs mongod, so the pid stays the same across a container start, and a pid check misses the restart. Renewing after a restart either hides the loss or freezes a member that just came back.
- Source: #6427
