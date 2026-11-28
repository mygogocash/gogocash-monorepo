# Sorting keys inside a labelling pass renumbers the labels

- Lesson: When a recorder names ids in first-seen order (`generated-<n>`, `pinned-<n>`), do not sort object keys in that same pass. Sorting changes the order in which the pass meets the ids, so the labels change, and with them the recording's content, not only its bytes. Sort the one row effect the server lays out itself (the upserted collection) before the labelling pass, and leave every other effect in its own order.
- Why: On #6918, sorting keys in the pass that labels ids turned `pinned-3` into `pinned-1` in the two-at-once step and failed its replay. Sorting only the `terms_acceptances` row keys left 37 of the 90 older recordings byte-identical and changed 52 in key order alone, and three from-scratch recordings, one in each of three time zones, were byte-identical.
- Source: #6918
