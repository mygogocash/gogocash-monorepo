# Read Received constructor in Jest to tell driver errors from retry throws

- Lesson: When a mutant fails `rejects.toBeInstanceOf(X)` with `Received constructor: Error`, treat the plain `Error` as the test's own attempt-counter throw showing the driver retried, whereas real driver failures print `MongoBulkWriteError` or `MongoServerError`.
- Why: Jest omits the error message on `toBeInstanceOf` mismatches, so reading the constructor name is how `#6647` re-check logs distinguish driver retries from direct driver errors.
- Source: #6647
