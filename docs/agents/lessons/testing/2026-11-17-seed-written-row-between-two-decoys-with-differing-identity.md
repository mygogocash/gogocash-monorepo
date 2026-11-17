# Seed the written row between two decoys with differing identity fields

- Lesson: In write port contracts, seed the target row between two decoys (first stored with the lowest id, last stored with the highest), give the stored row an author label and admin id that differ from the update's, keep a second-delete-answers-0 check, and assert both decoys and the updated identity fields.
- Why: On `#6665`, dropping the `_id` filter or `$set` identity fields passed a simple contract, and even with two rows a mutant hitting the highest `_id` (`sort({ _id: -1 })`) survived until the target sat between two decoys.
- Source: #6665
