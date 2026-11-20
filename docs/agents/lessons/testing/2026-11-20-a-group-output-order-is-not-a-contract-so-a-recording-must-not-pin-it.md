# A `$group` output order is not a contract, so a recording must not pin it

- Lesson: A `$group` returns its groups in an order the server does not promise. In a recorded command log, put every `$in` list in a fixed order; in a recorded answer, put the keys of an object a route builds from a `$group` (`by_status`, a tier count) in order, with a test-only interceptor in the recorded module.
- Why: A re-replay of unchanged recordings on a new mongod failed 35 of 680 steps: the subscription `by_status`, the credit-score tier `counts` and the charged-member `$in` list of the membership summary came out in another order. The body is compared byte for byte, so an object key order moves the etag.
- Source: #6402 Part 20
