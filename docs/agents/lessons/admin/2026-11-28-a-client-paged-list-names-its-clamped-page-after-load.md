# A client-paged list waits for a fresh read before clamping a deep link

- Lesson: Refetch on mount and require both `isSuccess` and `isFetchedAfterMount` before displaying a clamped page or writing it back to the address.
- Why: A cold list starts with zero rows, and cached rows can be too few on a revisit. Either can make a valid `/quest?page=3` appear out of range. After the fresh read, an out-of-range link can safely show and name the actual last page.
- Source: #7164 (Quest list, #5707 S13)
