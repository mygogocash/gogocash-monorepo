# List the output tree and refuse links before the first write

- Lesson: A generator that refuses symbolic links in its output folder must lstat the folder itself and walk the whole tree before it writes anything, and a test must run the real write function in a temporary folder with a linked subfolder, a linked file and a linked root. A reorder in the script alone is not enough: no test runs the script, so the old order would come back unseen (#6979 fix round 2, tests T3 to T5, mutants N17 and N18).
- Why: `writeFileSync` and `mkdirSync` follow a symbolic link. The transaction-inventory generator wrote every shard before it listed the folder, so a linked shard folder got a new file outside the tree and a linked shard file overwrote its target, and only then did the listing throw (#6979 first pass, plants d and e). `readdirSync` on a linked root lists the target, so the walker alone does not see that the root is a link.
- Source: #6979
