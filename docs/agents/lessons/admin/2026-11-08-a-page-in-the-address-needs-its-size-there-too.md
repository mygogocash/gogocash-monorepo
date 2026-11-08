# A page number in the address needs its page size there too

- Lesson: When a list keeps `page` and `open=<id>` in the address (`useAddressView`), keep the Show size there as well (`size`, read only as one of `PAGE_SIZE_OPTIONS`, the default 25 never written), carry it through every href the page builds from scratch (filters, tabs, frames, Clear filters, the Back link), and test a remount on the address after Show 50 and Review on row 30.
- Why: The Withdraw queue held Show in component state, so after Show 50 a reload, a copied link or Back from the member's page read 25 rows, and the page dropped `open=r30` as not in the list. The page number meant different rows than the address said.
- Source: #5812 (card #5707, review round 5 M1)
