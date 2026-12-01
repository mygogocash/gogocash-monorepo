# Mutate a contract's stand-in from HEAD-blob copies in one jest process

- Lesson: To mutate a store-neutral contract's stand-in without editing a tracked file, generate mutant copies from the HEAD blob by exact single-match replacements and run the contract on all of them in one jest process.
- Why: In the #7180 review, 23 copies plus the unmutated one ran in 2 s, and the tracked file's blob never changed.
- Source: #7180 (`notes/reviews/7180-caba37d.md`)
