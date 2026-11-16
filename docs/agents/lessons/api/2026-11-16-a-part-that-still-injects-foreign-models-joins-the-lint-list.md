# A Part that still injects foreign models joins the lint list

- Lesson: A Part whose module still injects models it does not own still joins `MODULES_BEHIND_THE_LAYER`, with one named exception per foreign call (the ticket that moves the owner, and why).
- Why: Left off the list, the module is not guarded at all. The linter only scans folders named in that list.
- Source: #6651
