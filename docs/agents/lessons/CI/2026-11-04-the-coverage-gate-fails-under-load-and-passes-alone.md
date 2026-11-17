# The coverage gate fails under load and passes alone

- Lesson: The admin coverage stage failed while two mutant runs shared the machine, and the same run alone passed (945 files, 11676 tests).
- Why: Nothing was pushed. Do not start a ship while two heavy mutant or recheck runs are going, and re-ship once load is under about 10.
- Source: #5211
