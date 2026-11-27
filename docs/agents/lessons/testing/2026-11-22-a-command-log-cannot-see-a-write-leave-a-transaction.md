# A command log cannot see a write leave a transaction

- Lesson: The command summarizer drops session and abort fields, so a write that escaped its transaction still matches the log. Refuse the next write in the same transaction and record the rows: the earlier row is absent when the session was passed, and present when it was not.
- Why: The provisional-score apply inserts an event, a state and a projection, then completes the job, inside one transaction. Dropping the session from the event insert left a row and every recording stayed green, because no apply step failed after its first write.
- Source: #6905
