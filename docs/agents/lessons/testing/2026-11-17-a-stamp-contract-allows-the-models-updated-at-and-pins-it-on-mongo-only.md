# A stamp contract allows the model's updatedAt, and the Mongo-only spec pins that it moves

- Lesson: A shared contract for a stamp written through a Mongoose model with timestamps compares a stamped row without `updatedAt` and asserts the unlisted rows are untouched whole, `updatedAt` included. The Mongo-only spec then asserts `updatedAt` moves on the listed rows and on no other. A stamp written on a raw collection has no such field, so its contract compares the whole stamped row with only the stamp added.
- Why: In #6401 Part 7 `offerModel.updateMany` adds `updatedAt` to the `$set` (step 17 of the ops-alert recording shows it), while the reservation stamp through `db.collection(...)` does not. One strict "only ops_alerted_at changed" assertion would fail the offer side, and one lenient assertion would hide a second field written on the reservation side.
- Source: #6401 Part 7 (`apps/api/src/ops-alert/alert-sweeps.port.contract.ts`)
