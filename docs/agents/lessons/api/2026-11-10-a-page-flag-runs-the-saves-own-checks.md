# A page flag that says a save will pass runs the save's own checks

- Lesson: when the API tells a page whether a save will pass (`can_edit_info`, `can_make_main` on the brand page), compute the flag with the save's own checks on the save it would make (one shared predicate, a dry run of the same plan), never a second copy of the rule, and pin it with one parity test per case that reads the flag and then makes the save.
- Why: Make main link is refused not only for the picked programme but also for any link whose Top Brands the save moves (`followTopBrands`), so a flag built from the programme alone would still show a button that answers 403.
- Source: #2890 (slice 3, the API-side flag)
