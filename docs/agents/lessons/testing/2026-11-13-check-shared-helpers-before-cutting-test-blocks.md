# Before deleting a block of tests, check which helpers the rest of the file still uses

- Lesson: When removing describe blocks for a retired behaviour, grep the remaining tests for every helper, fixture and constant defined inside the cut range (for example `mountMerchant`, `MINTED`, `renderConsentWall`) and keep the ones still referenced. Run the whole file afterwards, not just the edited tests.
- Why: A cut helper turns unrelated tests red with a ReferenceError, which looks like a real failure and costs a round of restoring from HEAD.
- Source: #3115 (missing-order claim flow: customer-shop-detail render tests, 13 Nov 2026)
