# A tab scene stays mounted: hide-on-mount is not hide-on-open

- Lesson: A bottom-tab screen stays mounted when the member leaves it. Anything that should hide or reset "every time the screen opens" (a revealed member ID, a sheet, a sub-tab) must run on blur or focus (`useFocusEffect`), not only in mount state.
- Why: After Show ID on Profile in #5851, going to Home or Settings and back still showed the full ID, because the mask ran only when the page mounted.
- Source: #5851 (review round 1, L1)
