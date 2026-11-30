# Make a model stand-in's create resolve to a document

- Lesson: A model stand-in's `create` must resolve to a document whose `toObject()` is the plain row, as Mongoose's does, and the contract must call `expectPlainRow` on every insert answer. Otherwise an adapter that hands the created document across the port passes both columns.
- Why: On #6891 mutants R1 and R4 (an insert returns the created document) survived the stand-in and MongoDB: the stand-in's `create` answered a plain object, and the contract read only `_id` from insert answers.
- Source: #6891 fix round 2
