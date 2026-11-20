# The harness's audit read shows up in a command log as `getMore` after 101 rows

- Lesson: A command log that names the audit collection also sees the harness's own whole-collection read (`find` with `$natural`), and from the 102nd audit row on its `getMore`s. Empty the audit collection before each step and skip those two commands by their shape, so a recording does not depend on how many steps ran before it.
- Why: From step 807 of the credit-score recordings on, every command list ended with `getMore: admin_activity_events`: the count of audit rows the earlier steps had written, not anything the route does. A run narrowed to one step would have recorded none.
- Source: #6402 Part 20
