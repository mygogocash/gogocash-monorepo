# Re-read each paged step's recording after a seed row is added

- Lesson: A step named for what one page holds (`142-page-whose-rows-name-no-order-number-reads-no-claim`) keeps its name when a new seed row sorts before its page, but the page then holds other rows, and a re-record writes them green. After adding rows to a list's seed, re-read every paged step's recording against its name (here: no row with an order number, and no claim read among the commands), and pick the page from the rows the name speaks of.
- Why: #6405 Part 1: seed rows added for the coverage audit moved step 142's page twice, each time onto rows its name did not describe. The second time only the mutation sweep showed it: MO56 (always read the claims) left 142 green and failed only 143 and 152. Step 142 now asks for `page=1&limit=2`: the bare row and order 9017.
- Source: #6405 Part 1
