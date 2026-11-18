# Refuse a write at the shared model object to test a move both ways

- Lesson: To prove a transaction rolls back when one of its own writes fails, refuse that write at the Mongoose model object that the service held before the move and the adapter holds after it: `jest.spyOn(model, 'findOneAndUpdate')`, pick the write by its update, and hand back a query whose promise rejects with a coded error. Assert the caller gets that same error (`toBe`) and every row and the integrity epoch are unchanged. The same test then runs against main's service and the moved one with only the construction changed.
- Why: A throw after the write cannot see an `fn` that swallows the write's own failure (#6773 review L-2). On #6462 Part 5, 13 such tests on a real replica set failed against a swallow mutant of each transaction site on main's service (SW1 to SW7b) before the move, and pass unchanged after it.
- Source: #6462 Part 5
