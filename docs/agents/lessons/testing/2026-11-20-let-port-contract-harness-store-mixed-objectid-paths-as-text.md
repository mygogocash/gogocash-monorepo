# Let port contract harnesses store Mixed ObjectId schema paths as text and pin text values

- Lesson: When a schema declares a Mixed path with the bson `Types.ObjectId` class, give the port contract's harness an explicit way to store an id as text and pin the answer for a text value.
- Why: On #6814, both harnesses' `stored()` converted every `gogocash_user_id` string into an ObjectId, letting mutant R6 (`toHexString()`) survive 41 module CI suites, the fake contract, the adapter spec, and MongoDB.
- Source: #6814 (6814-efa804f)
