# A search kept out of the address still reads the old address page for one render

- Lesson: When a page keeps `page` in the address but a typed search in component state, a new search renders once with the old address page. A flag set during that render (`const page = searchMoved ? 1 : address.page`) never reaches the committed render, because React re-runs the component and drops the first pass. Remember which search the address page was chosen under (`pageSearch` and `seenPage` in `TransactionsPage`), read page 1 until the address page changes, and drop `page` from an effect. Test it with `lagAddress()` and assert that every list read for the new search is page 1.
- Why: Transactions read `search@2` before `search@1` when a search was typed on page 2. The API logs a search by User ID with its page (#5303), so the stray read was an extra access-log entry that the page never made while `page` lived in component state.
- Source: card #5707 (S13 transactions)
