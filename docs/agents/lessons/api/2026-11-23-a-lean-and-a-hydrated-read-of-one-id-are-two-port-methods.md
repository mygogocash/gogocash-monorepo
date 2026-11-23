# A lean and a hydrated read of one id are two port methods

- Lesson: Merge two service reads into one port method only when they are the same Mongoose call, lean or hydrated included, not only the same command on the wire: a `findById(id).lean()` and a `findById(id).exec()` answer different values for a row that stores a number where the schema says text, or lacks a defaulted field. Give each its own method (here `storedCategory` and `categoryToEdit`) and show the call-site arithmetic with the reason.
- Why: On #6402 Part 28 the audit's before (lean) and the legacy save's read (hydrated) both read the category by the route's id; legacy step 119 pins the audit change `7 -> '7'` from the lean value and step 127 pins the cast `'7'` reaching the image store, so either single form fails one recording (mutants M15 and M16).
- Source: #6402 Part 28
