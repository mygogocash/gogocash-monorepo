# A server-minted upsert id is not the pinned counter

- Lesson: Resetting `Types.ObjectId.PROCESS_UNIQUE` and `index` pins only ids the client mints before the command. An `updateOne` upsert that omits `_id` lets the server mint it, and that hex changes on the next run. Name those ids `generated-<n>` in first-seen order, and keep an id that contains the pinned process-unique bytes.
- Why: Quest registration's terms upsert stores no `_id`. Replaying the recording failed on `terms_acceptances._id` while the decision insert, minted by the pinned counter, stayed put. A two-at-once command trace also retries, so that recording keeps the answers and the rows and marks the commands as a race.
- Source: #6403
