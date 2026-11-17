# Copy the old guard exactly when a read moves into an adapter, and return a real Promise

- Lesson: When a loop moves into an adapter, keep its guard as written (`record._id && name` is a truthiness test, so a falsy `_id` such as `0` is skipped), and pin the odd inputs in the helper's unit spec. Make each adapter method `async` and `await` the model call, so the port hands back a `Promise` and not a Mongoose `Query`.
- Why: The saved #6463 Part 5 brand adapter skipped only `undefined`, `null` and `''`, so a row with `_id: 0` was mapped where the old loop dropped it. Its `distinct` method returned the `Query` itself, a thenable that is not a `Promise` and that crosses the port as a Mongoose type.
- Source: #6463
