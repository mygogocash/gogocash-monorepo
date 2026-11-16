# A one-member freeze is lost when mongod starts again

- Lesson: `freeze-runner.mjs` holds a one-member step-down with replSetFreeze and renews it. A new pid means the hold is gone: report that and exit. Do not freeze the new process.
- Why: The step-down timer lets the only member elect itself, and replSetFreeze lives in that process. Renewing after a restart either hides the loss or freezes a member that just came back.
- Source: #6427
