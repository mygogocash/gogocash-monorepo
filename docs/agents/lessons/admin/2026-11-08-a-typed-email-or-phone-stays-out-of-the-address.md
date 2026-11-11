# A typed email or phone stays out of the page address

- Lesson: Never write a value the admin typed as an email or phone into the page address (`?search=`, `?q=`, or any other query). Look the record up through the rate-limited `POST /admin/lookup` (or park the query only on submit, the way `FrameTopBar` does), and drop `name` from a search input that has no form action so a pre-hydration submit cannot GET `?q=`.
- Why: The address is copied, stored in history, and logged at the edge. After #5816 kept Find linked records' typed contact out of the address, the classic header still sent it to `/users?search=` and `/users/mycashback?search=`, and Find linked records still sent `GET ...?q=` (review L2, L3, L6).
- Source: #5816 (review round 1 L2, L3, L6); leftovers tracked in #5887
