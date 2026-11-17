# A forced step-down needs maxTimeMS

- Lesson: A forced `replSetStepDown` with no `maxTimeMS` makes mongod 8.3.7 abort if it cannot take its lock within 60 s. Always pass a `maxTimeMS` well under 60 s, and report success only after checking the member is writable.
- Why: In #6603, behind `fsyncLock`, the runner printed `release hold: ok`, and mongod died by SIGABRT at 61.6 s.
- Source: #6603
