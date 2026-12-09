# A strict stand-in's TypeError on an added chain call is a call-shape kill, not an answer kill

- Lesson: When a strict stand-in lacks a chain method, a mutant that adds the call (an extra `.limit(20)`) fails the stand-in leg with "is not a function", which proves the call shape and nothing about the answer. Count it as a call-shape kill, check whether the real-store leg fails too, and when it does not, add a contract case whose answer the added call changes (for a cap, more matching rows than the cap, the one that matters stored last).
- Why: In #8027 R03 (`.limit(20)` on the tracked read) failed 7 stand-in tests with "limit is not a function" and passed every MongoDB case, while the sibling port on the same filter caps at 20. A 21-row case with the open row last now fails it by an answer on MongoDB.
- Source: #8027
