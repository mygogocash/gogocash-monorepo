# Seed empty lists and absent legacy fields in a populated contract world

- Lesson: For every list a port query takes (history `actions`, actor-label `entityIds`, `markets`), store matching rows and assert that the empty list answers nothing, on every method. For every read that promises rows as stored, seed a matching raw row with the field absent and one with it null, and assert the row comes back unchanged and the count agrees.
- Why: In #7389 an adapter that omitted the predicate for an empty list widened the history page and count, and an adapter that required `metadata` to exist hid legacy audit rows from the page while the count still included them. Both passed the contract and failed only recorded replay.
- Source: #7389
