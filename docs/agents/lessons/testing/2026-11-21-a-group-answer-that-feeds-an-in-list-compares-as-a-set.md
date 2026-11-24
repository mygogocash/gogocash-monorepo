# A $group answer that feeds a later $in list compares as a set

- Lesson: When a MongoDB spec runs main's calls and the port's calls one after the other and compares the commands as text, and one read's `$group` answer becomes a later query's `$in` list, sort every `$in` list (and the answered ids) before comparing. Keep every key in the order it was sent: only the order inside a set is made fixed, as `setsInOrder` in `admin/membership/testing/recording-kit.ts` does for the recordings.
- Why: The server does not promise the order of a `$group`'s output from one run to the next, so the paid count's `$in` list (built from the billing ledger's `$group` by member) can differ between two runs of the same code, and a byte comparison would fail on the group order instead of on a real difference.
- Source: #6402 Part 21b (`membership-summary.port.contract.mongo.spec.ts`, the wire comparisons)
