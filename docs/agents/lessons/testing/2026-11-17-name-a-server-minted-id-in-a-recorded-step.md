# Name a server-minted id in a recorded step instead of recording it

- Lesson: A `findOneAndUpdate` with `upsert: true` that inserts leaves the `_id` to the server, which mints it from the real clock and its own machine bytes, so a step that opens a row differs on every run. Take the row ids before and after the step, and in what the step records (commands and row changes alike) replace each id that is new with a name such as `<new thread>`, by `split(id).join(name)` on the JSON text. Client-minted ids stay exact: pin `Types.ObjectId.PROCESS_UNIQUE`, reset `Types.ObjectId.index` before each step, and let the harness freeze the clock. Seed every other thread with a fixed `_id`.
- Why: The chat send of a member with no thread upserts the thread, and the commands that follow carry its `_id`. Recorded as they were, that step could not replay twice. Named, it replays in three time zones, and the inserted message still shows which thread it belongs to.
- Source: #6468 Part 4
