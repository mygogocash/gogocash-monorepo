# Do not echo the grepped warning phrase in a phase script summary line

- Lesson: A phase script that greps its logs for a warning string must print a neutral label (such as `disk-warning lines: 0`) in its own summary or grep only the job and `mongod` logs, never the warning phrase itself.
- Why: In #6846 fix round 2, printing `available disk space lines in phase-2 logs: 0` made `grep -c "available disk space"` over the `quiet` log return 1 on a clean run.
- Source: #6846 (coordinator inbox), 21 Nov 2026
