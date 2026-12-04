# Warm every once-per-process index build before the first recorded step

- Lesson: a service that builds its indexes once per process (here the support-inbox notes adapter, which logs `support.index_bootstrap result=ok` on its first notes list) records that log line, and its `createIndexes` command, in whichever recorded step runs first. That step then fails when it runs alone or in another order. Trigger every such build in the test module's `onApplicationBootstrap` (for example, one empty `listMemberNotes([])` call next to `ensureSupportIndexes()`), so that no step records the one-time work.
- Why: the first recording pass of #6468 Part 10a put the notes bootstrap log in step n01 only; the step-alone check (one process per step through the env filter) would have failed on every other notes step.
- Source: #6468 Part 10a (PR A, `apps/api/src/support-inbox/support-inbox-p10a.recorded.mongo.spec.ts`)
