# Seed each $elemMatch clause on a separate array element in MongoDB contracts

- Lesson: Add a decoy document that satisfies each `$elemMatch` clause on a different array element in the MongoDB contract.
- Why: Without a split-element decoy, a dotted-paths mutant of `$elemMatch` in `#6810` passed the MongoDB contract and died only on the adapter query pin and recordings.
- Source: #6810 (6810-99b5be0)
