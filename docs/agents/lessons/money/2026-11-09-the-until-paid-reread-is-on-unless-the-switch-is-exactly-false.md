# The until-paid reread is on unless the switch is exactly false

- Lesson: The until-paid re-read is on unless `INVOLVE_REREAD_UNTIL_PAID_ENABLED` is exactly false, so a missing variable switches it on at the nightly worker run.
- Why: The worker boot can report legacy crons on while the API process reports them off. Read the worker's own switch.
- Source: #3107
