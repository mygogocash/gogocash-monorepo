# Name the id of a row a recorded step deletes, or the server-minted id stays in the recording

- Lesson: A recorded step names a server-minted thread id `<new thread>` by listing the threads that exist after the request. A hook that deletes that thread during the step (the "thread is gone before the ack reads it" case) leaves it out of that list, so the minted id is written into the file and the next replay fails with a different id. Have the hook push the ids it is about to delete into a list the naming helper also replaces, and grep the recordings for any 24-hex id that is not a seeded or pinned one (`grep -ohE '[0-9a-f]{24}' *.json | sort -u`; the 64-hex signature digests show up as pairs).
- Why: In #6468 Part 6 step 42 passed when it was recorded and failed at once on the first replay (`6afd1861...` against `6afd1886...`); it was the only one of the first 60 steps that deleted its thread.
- Source: #6468 Part 6
