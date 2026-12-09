# The users fake must honour findOne's projection and lean arguments

- Lesson: When an adapter sends `findOne(filter, projection, { lean: true })` or `findById(id, projection)`, check that the in-memory fake applies the second and third arguments, not only the chained `.select()` and `.lean()`. Add a fake spec for the argument form before a contract relies on it.
- Why: `createFakeUserRead` ignored those arguments, so a contract that pinned "no other field" for the merge-pointer read would pass on MongoDB and fail on the fake, or pass on the fake for the wrong reason when a projection was dropped.
- Source: #6400 Part 24a
