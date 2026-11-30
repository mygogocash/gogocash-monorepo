# Pin a read in a transaction by committing a change in the middle of the call

- Lesson: A read that comes before the transaction's first write cannot be pinned by an abort or by reading an own write. Give it an answer of its own by letting another request commit a change after the transaction's first read and before that read. Wrap the model so the call just before the read runs that commit: insert a competing row, or delete the row about to be read. The read inside the session still sees the rows as they stood at the transaction's first read. The same read outside the session sees the change.
- Why: On #6918 five reads carried a session that no answer showed. With a competing account inserted before the create, the in-session path retries on the write conflict and adopts that account, and the session-less path fails with a duplicate key. With the inviter deleted before its lookup, the in-session path still saves `referred_by`, and the session-less one saves none.
- Source: #6918
