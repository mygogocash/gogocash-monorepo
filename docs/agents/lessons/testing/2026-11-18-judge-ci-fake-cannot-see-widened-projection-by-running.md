# Judge "the CI fake cannot see a widened projection" by running widened-select mutants in plain jest as well as in test

- Lesson: Judge "the CI fake cannot see a widened projection" by running widened-select mutants in plain jest as well as in test:mongo, one per read and one on a field no fixture stores: the services' unit specs that assert the exact select object through the real adapter kill them, and only id-list reads that map rows to _id need the real-MongoDB command pins.
- Why: The contract fixtures alone cannot see a field no stored row has (#6628 F3).
- Source: #6660 ([6660-5b2f424])
