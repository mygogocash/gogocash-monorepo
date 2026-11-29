# A failed durable media write keeps its request key

- Lesson: When a durable media write (`PolicyMediaWriteService.execute` or `executeWithTx`) fails before its commit lands, the failure resolution compensates it (the objects are deleted) and leaves its command row with `status: 'failed'`. A retry with the same `request_key` and payload then answers 409 `IN_FLIGHT`, and nothing is written or uploaded: a retry needs a new key. A brief or test that expects the same key to succeed after a failure is wrong about main; pin the 409.
- Why: the #6463 Part 16 brief asked for "a retry with the same request_key then succeeds once" after a rollback. On main's service the retry answered 409 `IN_FLIGHT` (`replay.status` is neither `committed` nor absent), so the money spec pins that, and a transient failure inside the commit (the store runs it again, and it commits once) is the case that does succeed.
- Source: #6463 Part 16 (`apps/api/src/offer/offer-create-transaction.mongo.spec.ts`)
