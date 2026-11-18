# Stage an order under its old network id by setting the id after the first write

- Lesson: To record an AccessTrade or Optimise order stored under its pre-#3110 31-bit id, store it through the pull and then `updateOne` its `conversion_id` to `legacyNetworkConversionId(...)`. Do not hand the legacy id to the staging write: `storedNetworkConversionId` settles `conversion_id` on every ingest write, so the staged row is stored under the derived id. Read the step's final row id in the recording before trusting a "keeps the old id" step.
- Why: The postback suite's step 76 ("order stored under the old id keeps it") ends with a row under the new id, so no recording pinned the branch that returns a stored legacy id, and a change that always returned the derived id would have passed it. The pull suite's steps 106 and 115b stage the row with the id set afterwards and end on the 31-bit id.
- Source: #6466 Part 2
