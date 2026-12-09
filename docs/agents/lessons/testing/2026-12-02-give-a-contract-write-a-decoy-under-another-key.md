# Give a contract write a decoy under another key, and one per key field

- Lesson: For a port write or re-read whose filter is the key plus conditions, store a decoy first that every other condition accepts and that differs only in the key (and one decoy per key field, such as `provider_account`), then check the keyed row changed and each decoy did not.
- Why: #7387's update, insert and read-state cases kept their one decoy out by the conditions, so an adapter that dropped the key or its `provider_account` passed both legs, and two such mutants passed every suite in the repository.
- Source: #7387
