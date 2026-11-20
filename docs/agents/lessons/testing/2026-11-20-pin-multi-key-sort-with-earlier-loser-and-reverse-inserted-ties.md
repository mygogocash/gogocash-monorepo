# Pin a multi-key sort comparator with an earlier-key loser and reverse-inserted ties

- Lesson: A multi-key sort comparator is pinned only when at least one row that wins on a later key loses on an earlier key and tied rows are inserted against the tie-break order.
- Why: On #6812, `sort=live_rate` kept passing with the `live` key or the name tie-break removed.
- Source: #6812 (6812-ea2614e). See also [record-and-test-proposed-step-before-reporting-a-surviving-mutant](./2026-11-20-record-and-test-proposed-step-before-reporting-a-surviving-mutant.md), where no row could have an inactive high rate (`customer_rate` is null for every non-live row), so swapping `live` and `rate` was an equivalent mutant.
