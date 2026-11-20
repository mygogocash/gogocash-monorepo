# Pin one-row writes on unique-index collections by command text and updateMany mutants

- Lesson: When a contract store enforces a unique index that prevents seeding two matching rows, pin a one-row write on that collection by its recorded or command-spec text and check it with an `updateOne` to `updateMany` mutant.
- Why: On #6827, mutant OWN5 (`updateMany` on exact tap) survived the MongoDB contract due to the unique index and died only on the recorded `multi` flag.
- Source: #6827 (6827-1878a89)
