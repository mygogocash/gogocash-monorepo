# The quest score fake's findById drops its session

- Lesson: `FakeQuestScoreStore.model(name).findById(id)` takes no options and always reads the committed rows. When a port reads by id inside the caller's transaction, build the stand-in leg on `findOne({ _id }, fields, { session })` instead, so the uncommitted-read case and the drop-session mutant behave on the stand-in as they do on MongoDB.
- Why: In #6403 Part 7b-1 the operator's quest read moved behind its port with the caller's token. On the fake's `findById`, the shared case that reads a quest seeded inside an aborted transaction answers null even when the adapter passes the session, so the stand-in leg cannot tell a forwarded session from a dropped one.
- Source: #6403 Part 7b-1, PR B
