# Race an atomic remove against another remove, and revert each fix alone

- Lesson: When a PR makes a cart-style remove atomic, its race test must run two removes of different lines at the same moment (or force the other write between the remove's read and its write); a remove raced against an add almost never interleaves. When one mutant reverts two fixes at once, also revert each fix alone: a combined mutant can die on one fix's test while the other fix has no test at all.
- Why: On #7843 the read-then-replace `removeCartItem` from main, put back alone, passed the remove-plus-add race in 99 of 100 rounds, because the add reads the product before it touches the cart. Two concurrent removes lost a removal in 40 of 40 rounds on main's remove and in 0 of 40 on the pipeline update. The PR's "Mutant 2" reverted both item writes and died on the add race, so the remove fix looked covered when it was not.
- Source: #7843 (fix round 1, review M2)
