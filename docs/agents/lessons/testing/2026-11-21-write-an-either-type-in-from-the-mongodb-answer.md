# Write an either-type $in comment from the MongoDB answer

- Lesson: When a port sends an either-type `$in` (`mongoNumberOrTextIn`) and the Mongoose schema casts it to one type, a fake that does not cast answers a row stored as the other type. Write the port comment from the MongoDB answer.
- Why: On #6837 `findConversionsById`, the fake finds a text-stored id, MongoDB never does (step 114), and the port comment described the fake.
- Source: #6837 (either-type $in), 21 Nov 2026
