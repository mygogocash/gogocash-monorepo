# A command pattern kills processes in every checkout

- Lesson: Stop a local process by a PID you started. A `ps | grep` list built from tool names also matches other worktrees, because the start command is the same in every checkout.
- Why: On 11 Nov 2026, during #5796 slice 2b, a kill list whose alternatives included `vitest run` also matched two coverage runs in another worktree, and they were signalled before the list was read.
- Source: #5796
