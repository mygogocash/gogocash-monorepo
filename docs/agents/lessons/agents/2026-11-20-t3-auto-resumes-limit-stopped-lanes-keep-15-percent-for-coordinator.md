# T3 auto-resumes limit-stopped lanes in their worktrees; keep 15% window for coordinator

- Lesson: After a 5-hour limit reset, T3 auto-resumes stopped lanes in their own worktrees with partial work intact, and `task_cancel` on the original task id stops the resumed run even if it answers failed; budget ~0.6% per lane per minute (~2.5 lane-hours total) and keep 15% for the coordinator.
- Why: Three resumed lanes burned about 1.8% per minute after the 03:20 reset, which would have emptied the window before the morning batch.
- Source: #6465, #6402, coordinator notes, 20 Nov 2026
