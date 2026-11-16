# Pin the adapter's duplicate rule, not only run

- Lesson: A duplicate-key test that goes only through `TransactionPort.run` cannot see the adapter's rule. Pin it directly: `writeCells` rejects inside `run`, and a callback that swallows the duplicate still ends `run` with an error after one attempt.
- Why: In #6647, three mutants of the adapter's catch passed all 68 tests.
- Source: #6647
