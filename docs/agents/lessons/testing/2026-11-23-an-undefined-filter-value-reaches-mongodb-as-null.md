# An undefined filter value reaches MongoDB as null, so a fake must not drop it

- Lesson: Mongoose hands a filter value of `undefined` (such as `revision: current.revision` for a row that stores none) to the driver unchanged, and the driver's command serializer sends it as BSON `null`, which matches only a null or missing field. A fake model must send `null` too, not drop the key (a dropped key matches every value). Prove what is sent by behaviour on a real replica set (a row at revision 1 answers null, a row with none saves), never by `JSON.stringify` of a `commandStarted` event, which hides `undefined` keys.
- Why: On #6402 Part 28 the first fake dropped the key, citing a probe that printed the filter with `JSON.stringify`; the pre-push review read the driver (`ignoreUndefined: false` for commands) and the behaviour probe confirmed it. The contract now pins the no-revision save on both stores, and mutant M26 (the old drop) fails it.
- Source: #6402 Part 28
