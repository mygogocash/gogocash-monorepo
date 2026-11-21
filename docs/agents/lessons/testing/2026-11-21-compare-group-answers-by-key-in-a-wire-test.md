# Compare a $group read's answer by key in a wire test, and concurrent commands as a set

- Lesson: A test that runs main's call and the adapter's on the same rows and compares their answers must sort the rows of a `$group` read by key first: MongoDB promises no group order, and two runs over the same rows can answer in different orders. Compare the commands of a `Promise.all` or of one read's joins as a sorted set too; keep every other command list in sent order.
- Why: On #6402 Part 22b the first run of the subscriptions wire comparison failed once on the holders read: the two commands were byte-identical, but main's run answered member 1 first and the adapter's run member 3 first. With group rows sorted by key, the spec passed 103 of 103 on repeated runs.
- Source: #6402 Part 22b
