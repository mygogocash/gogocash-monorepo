# GoGoCash Home mascot: compact runtime handoff

Static development candidates, 1 October 2026. Research and backlog: [epic #3071](https://github.com/mygogocash/gogocash-monorepo/issues/3071); art review: [#3072](https://github.com/mygogocash/gogocash-monorepo/issues/3072).

## Approval status
The owner approved the greeting character direction. The announcement, promo, celebration and idle derivatives preserve that direction and passed export/visual QA, but individual pose approval and real-app accessibility/localization/device checks remain open. These are static raster illustrations, not a vector character, animation or rig.

## Files included here
- `poses/`: five transparent lossless 288px WebP poses: greeting, announcement, promo, celebrate and idle
- `ui/`: editable native-vector bubble shells, close icon and proposed light/dark tokens
- `previews/mobile-scale-check.png`: small-size review sheet
- `asset-manifest.json`: exact included pose files, hashes, dimensions, alpha bounds and anchors
- `INTEGRATION.md`: sizing, placement, reduced motion, theme and accessibility guidance
- `qa-report.json`: source-pack checks and remaining release gates

The complete 75-export PNG/WebP pack, high-resolution raster sources and full contact sheet were delivered separately to the owner as `gogocash-mascot-assets-v1.zip`. They are not silently assumed to exist in this compact directory. This branch gives repository developers directly usable runtime candidates without relying on private Library links.

## Usage
Use 288px images at up to 96dp with 3x source density, or downscale for 64/80dp widgets. Use contain sizing. Keep the speech bubble, localized copy, CTA and dismiss controls native and separate. Use celebration only for a real completed achievement; the gift image alone is not evidence that a reward was earned.

Reuse the existing Home floating-widget layout primitives, but preserve the authenticated campaign/consent boundary in #3071. Do not turn this asset upload into a public campaign or change feature flags. Copy approved assets through the existing production media pipeline during implementation; GitHub file URLs are development references, not production imageUrl values.

## Provenance and limits
GoGoCash's existing welcome artwork was inspected for identity context, then a new transparent greeting was generated and owner-approved. The four derivatives were generated from that approved greeting. The original welcome PR [#3060](https://github.com/mygogocash/gogocash-monorepo/pull/3060) calls its scene assets placeholders; it is not a final ownership or approval certificate.

No LINE/Brown art, private screenshot, account information, internal notes or character rig is included. No exclusive-rights or open-source-license warranty is asserted. Confirm brand ownership and final clearance before broader distribution.

This assets-only branch changes no application code and is not a release or deployment. Technical scope/pacing remain proposed in the epic.
