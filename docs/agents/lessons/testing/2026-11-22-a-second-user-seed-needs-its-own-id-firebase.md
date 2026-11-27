# A second user seed needs its own id_firebase

- Lesson: A contract that inserts two users must set a different `id_firebase` on each row. The users unique index treats a missing `id_firebase` as null, so the second insert fails with E11000 before the port is called.
- Why: The award-lock decoy (one unmerged member and one merged member) failed on `id_firebase_1`, and the lock assertion never ran.
- Source: #6921
