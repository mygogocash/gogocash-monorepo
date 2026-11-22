# A Mongoose array's map in a command log overflows the stack

- Lesson: When a command listener walks a driver command, copy arrays by index. Do not call `Array.map` (and do not call `exact()`, which does). A command can still hold a Mongoose document array, whose `map` returns another document array and recurses until the stack overflows. That overflow is thrown inside the request, so the recording stores a 500 for a write that would have committed.
- Why: The flash-sale update recording stored `500 Internal server error` with `abortTransaction` and no `findAndModify`. The filter's log was `Maximum call stack size exceeded` at `exact-command-log.ts` calling `value.map`, through Mongoose's array `map`. Walking by index recorded the same update as 200 with `findAndModify` and `commitTransaction`.
- Source: #6396 Part 6 (`apps/api/src/flash-sale/flash-sale-p6.recorded.mongo.spec.ts`)
