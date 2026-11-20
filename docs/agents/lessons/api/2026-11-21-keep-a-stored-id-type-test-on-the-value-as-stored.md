# Keep a stored id's type test on the value as stored

- Lesson: When a port hands a stored id across as text, any test the service ran on the raw value (`isValidObjectId(user._id)`, `instanceof ObjectId`) moves into the adapter, on the value as stored, and only its answer crosses (for example a null id for "never link"). Running the same test on `String(_id)` is a different test: a Decimal128 id of 24 digits prints as 24 digits, which pass as hex text, while the raw value fails, so the moved service would link a row main left unlinked.
- Why: the GoGoPass ledger writer links a billing row only to a member whose id `isValidObjectId` accepts. A probe of main's writer against the moved one over odd stored ids (an ObjectId, 24-hex text in capitals, other text, null, a number, a Date, a Binary, a 24-digit Decimal128) found only the Decimal128 case differing under the text test; with the test in the adapter every case answers alike.
- Source: #6404 (Part 1b)
