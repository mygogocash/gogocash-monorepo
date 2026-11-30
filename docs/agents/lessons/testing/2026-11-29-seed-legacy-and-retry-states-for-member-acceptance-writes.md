# Seed legacy and retry states for member acceptance writes

- Lesson: Seed raw member rows with no acceptance fields, with only the fields older versions wrote, and with the current version and hash at an earlier acceptance time. Assert each stored starting shape, then check the write result and the committed row on both contract legs.
- Why: A store can refuse a legacy member or report success without writing, leaving the acceptance prompt active. A store that skips the matching version and hash can also reject a retry after the first write committed.
- Source: #7278
