# Pin a pop-up's row for a deep link too, and skip the missing-record drop for it

- Lesson: A pop-up that shows the server's words (a refused Link) asks the page to read its list again. Keep the opened row for as long as the address names it, whether the admin clicked it or arrived on `open=<id>` (pin it the first time the list has it), and compute the missing-record drop from that pinned row. Test it by re-drawing the page with the list minus that account, from a click, a deep link and a `lagAddress()` click.
- Why: Contested orders took the row from the current list only, so a re-read that no longer listed the account closed the pop-up with the words in it and `dropRecord` rewrote the address. The mock's refetch never changed the list, so no test saw it.
- Source: #6229 review (M1)
