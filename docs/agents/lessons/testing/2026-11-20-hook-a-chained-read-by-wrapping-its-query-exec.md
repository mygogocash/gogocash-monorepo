# Hook a chained read at the seam by wrapping its query's exec

- Lesson: To run a competitor write after a route's read and before its write, when the read is chained (`findById(id).select(...).lean().exec()`), wrap the model method so it returns the real query with only `query.exec` replaced by one that awaits the original and then the competitor. A `mockImplementation(async ...)` returns a promise, so `.lean()` throws and the step records a 500 instead of the race. Take the nth call as an argument, since one route reads the same row several times.
- Why: In #6402 Part 36 the approve, reject, country membership and partner currency races (another admin answers, removes the programme, or changes one clause of the write filter) recorded the store's own answer only after `afterRead` replaced `afterCall` from the Part 35 kit.
- Source: #6402 (Part 36)
