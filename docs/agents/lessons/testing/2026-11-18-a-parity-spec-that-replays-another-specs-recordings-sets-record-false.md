# A parity spec that replays another spec's recordings sets `record: false` and asserts the exact list it leaves unreplayed

- Lesson: To prove a new caller changes nothing, replay the existing recordings of the helper it calls from a second spec, unedited. Use the same seeds and the same effect keys (each file compares whole), call the helper with the new argument in place of the old one, and pass `recordedServiceCalls(dir, { record: false, ... })`, so `RECORD_RESPONSES=1` can never write into the other module's folder. In `afterAll`, assert that `replay.unreplayed()` equals the exact list of files for helpers the caller never uses, rather than "no orphans", so a dropped or renamed step fails by name.
- Why: In #6465 Part 5b, `involve-cashback-reads.recorded.mongo.spec.ts` replays 15 of the 27 `offer-cashback-allowed` recordings through the reader `InvolveReadPort` hands out. The offer module's own spec keeps the orphan check for all 27.
- Source: #6465 (Part 5b)
