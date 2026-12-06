# Keep the source search with a cached open row

- Lesson: Store a cached open row with the search that supplied it. Discard it on omission only after a successful read for that search. Test changing the search while the revisit read is still pending.
- Why: Holding only rows that a fresh read confirmed closed the Coupons panel when the operator searched before that read finished. Remembering the source search kept the panel open across the change and still let a fresh omission from that search close it.
- Source: #7173
