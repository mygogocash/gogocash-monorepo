# A migration file in one simple query hides a missing transaction

- Lesson: Send each statement of a migration as its own command inside an explicit transaction. A test that a failed migration leaves no half state only fails when the transaction is removed if those statements are separate commands.
- Why: PostgreSQL wraps every statement of one simple Query message in a single implicit transaction. A runner that sends the whole file in one `query()` still rolls the file back when a statement fails, so deleting `BEGIN` and `COMMIT` leaves the half-state test green.
- Source: #6408
