# Pin ObjectId with `PROCESS_UNIQUE` and `index` per recorded step, not a constructor mock

- Lesson: In a `gototrack` recorded spec (`useRecordedApp`), reset `Types.ObjectId.PROCESS_UNIQUE` and `objectId.index = 0` in `beforeEach`, and never mock `new Types.ObjectId`: driver command replays and HTTP bodies stay aligned with minted `_id`s.
- Why: The first #6398 Part 6 draft mocked the ObjectId constructor to pin ids; `POST /gototrack/detect` then returned 500 on record and replay drifted on etag and ids. Pinning the counter per step matches the offer-member recordings pattern and keeps all 40 steps green.
- Source: #6398 Part 6 (`apps/api/src/gototrack/gototrack.recorded.mongo.spec.ts`, PR #6890)