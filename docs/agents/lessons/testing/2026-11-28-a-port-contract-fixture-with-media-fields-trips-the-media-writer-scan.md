# A port contract fixture with media fields trips the media writer scan

- Lesson: Keep media field names (`logo_desktop`, `logo_mobile`, `logo_circle`, `banner_mobile`, `logo_asset`, `banner_asset`, `image_asset`) out of a `*.port.contract.ts` (or any other non-spec helper) under `apps/api/src/{admin,offer,brand,involve,policy}` that also calls `create(` or another write. `policy-media-writer-inventory.spec.ts` scans every non-spec `.ts` there and reads the pair as a production media writer the inventory must list, so the shared contract fails a policy spec far from the Part. A fixture needs no media fields to pin a port.
- Why: the admin offer create contract's fixture carried the four logo and banner fields and called `h.port().create(`; the writer inventory spec failed 1 of 8 ("classifies every discovered production aggregate media mutator"). Dropping the four fields made it pass with no other change.
- Source: #6463 Part 16 (`apps/api/src/offer/offer-create.port.contract.ts`)
