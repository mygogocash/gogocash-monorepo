# A stored-index contract reads name, ordered keys, unique, partial filter and TTL only

- Lesson: A stored-index contract reads name, ordered keys, unique, partial filter and TTL only: give an exactness check such as hasDestinationIdentityIndex a decoy for each element including key direction, and pin a removal order in a CI-run test or say that only the nightly Mongo job sees it.
- Why: R10 (direction ignored) survived every spec, and R04 (v1 before v2), R06 (collation) and R07 (an ignored option) survived all three CI-run specs.
- Source: #6782 ([6782-9b77bcd])
