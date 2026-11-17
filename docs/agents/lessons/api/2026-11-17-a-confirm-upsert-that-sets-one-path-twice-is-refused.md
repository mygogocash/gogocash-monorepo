# A confirm upsert that sets one path twice is refused

- Lesson: MongoDB refuses an update that names the same path in `$set` and `$setOnInsert`. The ecom confirm upsert does that for `billable`, so the write never lands and the observer logs the refusal. A move keeps that update. The track upsert, which uses only `$set`, is the one two writers can race.
- Why: The first confirm insert on a real replica set failed with "Updating the path 'billable' would create a conflict at 'billable'". The unit mocks had accepted the update, so the refusal was invisible until the port contract ran.
- Source: #6397
