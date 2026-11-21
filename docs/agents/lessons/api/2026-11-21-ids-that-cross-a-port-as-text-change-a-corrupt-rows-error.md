# Ids that cross a port as text change the error a corrupt row raises

- Lesson: When a read's raw values (a `$group` `_id`, a stored member link) cross a port as 24-hex text and the next query turns them back into ObjectIds, pin what a stored value that is no id does on main and on the port in the MongoDB spec, and name the difference in the PR body. Main handed the raw value to Mongoose, which raises a `CastError` while it casts the next query; the adapter's `new Types.ObjectId(text)` raises a `BSONError`. Both fail before the second command is sent, so the answer (a 500) and the commands match, and only the logged message differs.
- Why: The billing ledger's writer always stores an ObjectId (its schema casts `user_id`), so only a raw write reaches this case; a review that compares main and the port on awkward rows reads an unnamed difference as an unnoticed one.
- Source: #6402 Part 21b (`membership-summary.port.contract.mongo.spec.ts`, "a member link stored as text that is no id")
