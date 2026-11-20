# A stand-in for a writing service writes one mark through the caller's session

- Lesson: When a recorded route hands a session to a service outside the move that writes in production (a Keep write, a claim attach), let the stand-in insert one row of its own through that session into a collection the command log watches (`STAND_IN_WRITES` in `admin/money-operations/testing/outside-services.ts`). The recording then shows whether the caller's transaction covered the call: the insert carries the transaction's `autocommit: false`, and after an abort the row is gone. A caller that stops passing its session leaves the row behind, a change no answer would show. Record the session the stand-in was handed too (`a session in a transaction`).
- Why: #6405 Part 1, steps 080, 083, 090, 097, 210 and 219: each Keep, note change and attach shows its mark inside the transaction with the Platform activity row, and each failed entry write shows the abort with no mark left.
- Source: #6405 Part 1
