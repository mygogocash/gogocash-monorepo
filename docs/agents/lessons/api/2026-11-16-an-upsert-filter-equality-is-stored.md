# An upsert filter equality is stored

- Lesson: A MongoDB upsert copies equality fields from the filter onto the inserted document when the update does not set them. `updateOne({ market: null }, { $set: { platform, provider, enabled } }, { upsert: true })` stores `market: null`, not an absent field. A contract that expects the field to be missing fails on the real server. The service still treats null as the base matrix, because it only accepts a two-letter string as a market.
- Why: The auth-provider-availability move kept the old filter (`market: null` matches base rows whose field was absent). The first contract draft asserted the new base row had no `market`. Real MongoDB stored null, and the recorded rows showed it.
- Source: #6396 Part 5 (`auth-provider-availability.mongo.adapter.ts` `writeCells`, recording `07-patch-ios-apple-and-google.json`).
