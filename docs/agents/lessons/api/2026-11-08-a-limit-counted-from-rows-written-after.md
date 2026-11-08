# A limit counted from rows written after the work needs a claim before the work

- Lesson: When a per-member limit is checked by reading rows that the request writes only after its slow work (a gather, a zip, an email), claim a slot first: an upsert on a document whose `_id` is the member id, with a range on its claim time in the filter, so a held slot fails the insert with E11000 and no index build is needed. Give it back in `finally` with a delete that matches the request's own random token, let a stale slot be taken over, and pin it with N requests at once against a fake gate plus a `*.mongo.spec.ts` run through `npm run test:mongo`.
- Why: `POST /pdpa/data-export` checked its one-a-day rule against `data-export-request` rows written after the email, so about 50 parallel requests all passed and each built a zip of up to 25 MB in memory and sent an email; a range in the upsert filter also stops MongoDB from retrying the failed insert as an update.
- Source: #5862 (P-M1)
