# When an insert probe becomes a delete

- Lesson: When an insert probe becomes a delete, test a real user with remove and no insert, and one with insert and no remove: the delete needs remove even before its database exists.
- Why: On mongod 8.3.7 a user with insert but no remove got Unauthorized (13) on a delete of freeze_probe.proof that had no database, and the unit test had neither user, so re-adding insert to NEEDED_ACTIONS survived (#6603 round 5, RM2).
- Source: #6603 ([6603-091a110])
