# A failCommand blockConnection runs after maxTimeMS starts

- Lesson: A failCommand blockConnection runs after maxTimeMS starts, so a command blocked longer than its maxTimeMS fails the moment it unblocks; read the server's slow-query line (id 51803) for errName to see what a blocked command did.
- Why: A 30 s and a 23 s block ended at 30 002 and 23 003 ms with MaxTimeMSExpired, so no late step-down landed (#6603 round 4).
- Source: #6603 ([6603-1401e28])
