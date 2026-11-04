# PhonePreview

The member app's screen at a fixed phone size, so the admin sees what members will see before saving.

## When to use

- Top brands, rails, banners, pop-ups, the floating bubble, the referral card and pop-up status (pages 31, 32, 45, 52 to 56).

Not for:

- A real screenshot of the app. Draw the parts from the page's own data.

## What you provide

- `label`: the preview's name for screen readers, "Home screen preview, Thailand".
- `children`: a static picture of the screen, drawn from the page's own data. The screen is `inert`: a link or button drawn inside it cannot take focus or a click. Pop-ups and the bubble sit over it with absolute positions; the screen is their positioning box and clips what does not fit.

## Anatomy and sizes

- Screen: 390 × 844 CSS px, `surface`, 36px corners, clips its content.
- Bezel: 12px of `ink` around the screen, 48px corners. The frame never shrinks in a row.

## States

- One state: what the page draws inside it.

## Do / Don't

- Do draw the unsaved order or picture, so the preview changes as the admin edits.
- Don't scale the content to fit; the size is the phone's.
- Don't put a working control in the children. The preview is a picture, and `inert` keeps its links and buttons from taking focus or a click.

## Source

- `apps/admin/src/redesign/ui/PhonePreview.tsx` and its test.
- The width is the phone the member app's tests use: `apps/app/src/__tests__/app-open-popup-media.test.ts` line 34 (390).
