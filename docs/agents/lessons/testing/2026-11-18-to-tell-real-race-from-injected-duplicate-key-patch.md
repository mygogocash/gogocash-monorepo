# To tell a real race from an injected duplicate key

- Lesson: To tell a real race from an injected duplicate key, patch the rival helper in a scratch copy to log the error code, codeName and errorLabels of every real rejection and read the output once; a note or a name can claim E11000 where the server answered WriteConflict 112 (TransientTransactionError, retried by withTransaction).
- Why: Step 243a's recorded note said "E11000 inside the transaction" and no replay can catch a wrong mechanism in a note.
- Source: #6764 ([6764-705dd34])
