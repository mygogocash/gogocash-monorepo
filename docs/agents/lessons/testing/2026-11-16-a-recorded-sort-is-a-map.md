# A recorded sort is a Map, and two reads in one step finish in either order

- Lesson: The MongoDB driver's find command stores `sort` as a `Map`. `Object.entries` on a Map is empty, so a command summary records `{}` and a flipped sort still matches the recording. Turn each Map into a plain object before summarizing. When one step runs a find and a count together, sort the recorded commands by their text: the server may start either one first.
- Why: The member sign-in page records (`member-sign-in.recorded.mongo.spec.ts`) kept `sort: {}` until the Map was expanded, so the `at` / `_id` order was not in the proof. `Promise.all` of `find` and `countDocuments` also made the command list swap between runs.
- Source: #6399 Part 1 (`apps/api/src/test-support/recorded-service-call.ts`, `apps/api/src/member-sign-in/member-sign-in.recorded.mongo.spec.ts`)
