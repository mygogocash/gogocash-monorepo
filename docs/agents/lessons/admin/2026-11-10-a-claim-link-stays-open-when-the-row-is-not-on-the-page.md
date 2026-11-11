# A claim link stays open when the row is not on the page

- Lesson: On the missing-conversions queue, keep a well-formed `open` id even when that claim is not in the current list page. The panel loads it by id. Move an inbound `?claim=` to `open` on the page, and do not call `dropRecord` because the row is missing. Drop only a page number that comes back empty after the list has settled.
- Why: `useAddressView` leaves a well-formed id that is missing from the rows already sent as the page's call, and the withdraw queue drops it. Copying that drop here closes a claim opened from a link when the row is on another page or filtered out.
- Source: card #5707 (S13)
