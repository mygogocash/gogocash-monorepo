# Write a swallow mutant with `.then(undefined, f)` so a fake query kills it on behaviour

- Lesson: A port contract's fake model often answers a thenable (`PromiseLike`: `then` and `exec`, no `catch`). A mutant that swallows the store failure as `await model.updateOne(...).catch(() => ...)` then throws a TypeError on the fake ("catch is not a function") on every call. The fake leg fails dozens of unrelated cases and reports the mutant KILLED, though no failure-path assertion did the killing. Write the swallow as `.then(undefined, () => ...)`, which every thenable takes. Then check that the failing cases are the store-failure cases, not a crash list.
- Why: On #6466 Part 10 the `.catch` form failed 36 and 46 cases on the fake leg (a crash) but 3 on real MongoDB. Rewritten with `.then(undefined, ...)`, it failed exactly the 2 store-failure cases on the fake leg.
- Source: #6466 Part 10, PR B
