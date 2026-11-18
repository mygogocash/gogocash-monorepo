# A "nothing left" test that only counts documents cannot see a probe that deletes something

- Lesson: A "nothing left" test that only counts documents cannot see a probe that deletes something; put a decoy document in the probe's namespace when removing must be ruled out too.
- Why: DeleteOne({}) in place of the fresh-id delete survived all three probe tests (#6603 round 5, RM1).
- Source: #6603 ([6603-091a110])
