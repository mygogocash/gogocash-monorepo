# Wait for this visit's list before correcting the address

- Lesson: Refetch on mount when an admin list can drop an `open` ID or clamp a page. Wait for `isSuccess` and `isFetchedAfterMount` before either correction. Test a revisit with the app's query client and hold the fresh response while checking the address.
- Why: A successful cached list can be missing both a newly added record and the page it belongs to. Correcting the address from that list loses the link before the fresh read can open it.
- Source: #7173
