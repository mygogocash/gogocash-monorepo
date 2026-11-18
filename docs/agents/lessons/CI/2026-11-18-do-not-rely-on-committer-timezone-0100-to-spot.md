# Do not rely on committer timezone `+0100` to spot a forged commit

- Lesson: Do not rely on committer timezone `+0100` to spot a forged commit; this wave also used `+0000`, with a committer date a few seconds after the original's, on unsigned commits.
- Why: 39 of the first 95 forged tips on 17 Nov had `+0000`.
- Source: #6747 ([6747-906087d])
