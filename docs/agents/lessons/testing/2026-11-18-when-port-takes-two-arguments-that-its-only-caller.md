# When a port takes two arguments that its only caller fills from the same values (here `fields` and `touch`)

- Lesson: When a port takes two arguments that its only caller fills from the same values (here `fields` and `touch`), give the contract one case where they differ, or name the swap mutant as equivalent.
- Why: In #6730 an adapter writing `fields`' times on a retry passed all 30 real-Mongo tests, although the port promises that a match applies only `touch`.
- Source: #6730 ([6730-b3bd7b4])
