# Await asPromise() on a Mongoose connection

- Lesson: To wait for `mongoose.createConnection(uri, options)` to open, await `.asPromise()` on the connection, as the other recorded specs do. In Mongoose 9 (9.11.4 here) a Connection is not thenable, so `await connection` returns at once, while the connection is still opening.
- Why: `quest-task-awards-p9.recorded.mongo.spec.ts` awaited the Connection itself. It passed only because Mongoose buffers commands until the connection opens. oxlint's `await-thenable` flagged it.
- Source: #7420 (Part 5b, area 2)
