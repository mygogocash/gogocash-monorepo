# Probe isValidObjectId on the installed bson

- Lesson: Probe the installed bson before reasoning about stored id shapes. Under bson 7 (mongoose 9.11) `isValidObjectId(5)` is false (bson 6 returns true), and `isValidObjectId({ id: '<24 hex>' })` is true while `new ObjectId(String(v))` throws.
- Why: On #6857 check 2 and N1, those two calls disagreed with the bson 6 reading and with `new ObjectId(String(v))`.
- Source: #6857 (bson 7 isValidObjectId), 21 Nov 2026
