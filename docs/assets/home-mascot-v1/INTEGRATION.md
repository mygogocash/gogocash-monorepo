# Integration contract

## Select the image
This compact GitHub handoff includes one 288px lossless transparent WebP per pose, suitable for 96dp at 3x or downscaled 64/80dp placements. Use contain, never cover. Full-canvas ground anchor is x=.5, y=.9375 for all exports. The separately delivered full pack also includes 1x/2x/3x PNG/WebP variants and original raster sources; those extra files are not part of this compact directory.

Use greeting for first welcome, announcement for product updates, promo only when a real eligible promotion exists, celebrate for a real completed achievement, idle for resting state. Gift artwork contains no reward claim. Keep amounts, offer validity, partner logos and regional claims in live localized UI.

## Existing app seams
Extend the existing HomeV2FloatingWidget artwork path rather than adding a second floating layer. Its `shape: 'artwork'` path supports transparent still imageUrl and contain sizing. Contract lives in `packages/contracts/src/floating-widget.ts`; current still URLs must be HTTPS. Host approved exports through the project's existing asset pipeline; Library attachments are review/download artifacts, not production CDN URLs.

This pack has no animation. Set animatedImageUrl to null/omit it. Static still works with reduced motion, low-power mode and failed animation loads. Do not claim a loop or rig exists. If a future animated WebP/GIF is commissioned, existing contract has a 300 KiB limit and requires a matching still; first/last frame, alpha and reduced-motion testing are additional work.

## Bubble, peek and placement
Render copy, close, CTA and Later as native accessible controls. SVG shells contain only editable body and tail shapes, no text. Prefer native rounded View/CSS and a separate tail path for flexible localized height. Proposed bubble max width 280dp mobile / 320px web, 16px padding, 20px radius, 8px gaps and 48dp Android, 44pt iOS and 44 CSS-pixel web action/dismiss targets.

Place the character at lower right above the tab bar plus safe-area gap; anchor bubble upper-left with tail near the character. Use full-body until peek is needed; for a peek put the image inside an overflow-hidden container showing its top 80% (face remains visible), aligned above the navigation. Do not cut through the face or touch-targets. Collapsed state reserves the character's own target, not an invisible full-width layer. On 320px screens and large text allow the bubble above rather than squeezing copy alongside the mascot.

Keep tab navigation, keyboard, checkout/payment/authentication flows and other critical controls clear. Measure native bottom navigation height and safe-area insets rather than hardcoding the mockup. Do not reuse global z-index as a way around overlay arbitration.

## Accessibility and themes
Decorative character: empty alt / accessibilityElementsHidden where native bubble already carries meaning. Give a collapsed actionable launcher a localized accessible label. Announcements must not move focus unexpectedly or spam live regions. CTA, Later and dismiss need independent labels and hit areas. Never place essential copy in the image. Respect reduced motion with static rendering and no entrance animation.

Light bubble #D8F8EF / ink #005D46 / button #005D46 / label white. Dark bubble #0D3D32 / ink #E8ECEA / button #00CC99 / label #04231B. These are local proposed component combinations grounded in existing theme colors, not a request to change global theme. White on primary #00CC99 fails ordinary-text contrast; do not import that combination into this new component. Validate the final rendered button/text pairings and focus treatment.

## Verify before shipping
Review all variant poses with the owner. Preview 64/96dp at device pixel ratios 1/2/3, light/dark, widths 320/390/430, Thai/Vietnamese/English and large text. Verify hide/dismiss/snooze behavior, screen-reader traversal, content expiration, campaign frequency and analytics with the separate backlog. Inspect real alpha on bright and near-black backgrounds. Treat slight pose angle differences as illustrations, not animation frames.
