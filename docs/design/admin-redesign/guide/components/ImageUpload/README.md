# ImageUpload

A labelled box to choose or drop one image, with its preview. The type and size rule is written under it and checked before anything is uploaded. The server's refusal is shown as it came.

## When to use

- A picture the admin uploads: brand logo and cover, banners, pop-ups, the bubble, quest banners (pages 34, 52 to 54, 56, 59, 66 and the merge pictures).

Not for:

- Proof photos an admin reviews. Use ProofPhoto.

## What you provide

- `label`: "Square logo". It also names the button: "Choose file for square logo", then "Replace square logo".
- `types` and `maxBytes`: the slot's rule, from the table below. Never guess a limit.
- `hint`: one more rule the server checks, after the rule line: "Square, at least 144 × 144 px."
- `current`: the saved image, `{ src, name, meta? }`; `meta` is one line, "1,024 × 1,024 px · 25 KB · 22/10/2026".
- `file` and `onFile(file)`: the page holds the picked file and uploads it. `onFile` only ever receives a file that passed the rule.
- `serverError`: the server's refusal of the upload, `getApiErrorMessage(error)`, unchanged. Clear it when a new file is picked.
- `disabled`: read only, no button and no drop.

## Limits by slot (from the server; use these values)

| Slot | `types` | `maxBytes` | Where it comes from |
|---|---|---|---|
| Brand square logo, brand cover | `["image/webp", "image/png", "image/jpeg"]` | `10 * 1024 * 1024` | API per-file limit `resolveMaxUploadBytes` in `apps/api/src/media/media-folders.config.ts` (lines 77 to 91); board copy "WebP, PNG or JPG, up to 10 MB." in `Brands.dc.html` line 3327. The server also checks the shape (`apps/api/src/media/brand-media-shape.ts`): pass "Square, at least 144 × 144 px." or "1,200 × 410 px wide, at least that size." as `hint`. |
| Home and page banners | `["image/png", "image/jpeg", "image/webp"]` | `10 * 1024 * 1024` | Types: `apps/admin/src/components/banner/FormUpdate.tsx` (lines 200 to 207, 328). Limit: `apps/api/src/admin/admin.controller.ts` (lines 122 to 123). |
| App-open pop-ups | `["image/png", "image/jpeg", "image/webp"]` | `10 * 1024 * 1024` | `apps/admin/src/components/banner/AppOpenPopupSettingsForm.tsx` line 488; `apps/api/src/app-open-popup/app-open-popup-admin.controller.ts` line 100. |
| Floating bubble, still | `["image/png", "image/webp"]` | `10 * 1024 * 1024` | `apps/admin/src/lib/floatingWidgetApi.ts` line 49; `apps/api/src/floating-widget/floating-widget-admin.controller.ts` line 66. |
| Floating bubble, animated | `["image/gif", "image/webp"]` | `FLOATING_WIDGET_ANIMATED_MAX_BYTES` (300 KB) | `packages/contracts/src/floating-widget.ts` line 46. |
| Quest banners | `["image/png", "image/jpeg", "image/webp"]` | `QUEST_MEDIA_MAX_UPLOAD_BYTES` (8 MB) | `packages/contracts/src/quest-media.ts` line 179; `apps/api/src/point/quest-media.validation.ts` lines 100 and 117 to 121. |
| Category icon | `["image/png", "image/jpeg", "image/webp", "image/gif"]` | `10 * 1024 * 1024` | `apps/admin/src/components/policy/CategoryIconPicker.tsx` line 247. |

- The classic forms check 32 MB (`MAX_ADMIN_UPLOAD_BYTES`, the admin proxy's body cap). The API refuses anything over its per-file limit first, so 32 MB is never a slot's rule.
- The API's 10 MB can be changed with `MEDIA_MAX_UPLOAD_BYTES` (or `GCS_MAX_UPLOAD_BYTES`) on the API. If it is, change this table.
- A page that sends several images in one request must keep their total within `MAX_ADMIN_UPLOAD_BYTES` (32 MB, `apps/admin/src/lib/uploadLimits.ts`), and check that total before upload. The admin proxy refuses a request body above it (`apps/admin/src/lib/backendProxy.ts`), and the body is the whole request, so form fields and multipart overhead count too. The server takes these in one request, and both totals are over 32 MB: home banners `image_1` to `image_5` (the `banner-home` route, `apps/api/src/admin/admin.controller.ts`), 10 MB each, 50 MB in all; and a quest save with up to eight banner files (`QUEST_BANNER_FIELDS` in `apps/api/src/point/quest-media.validation.ts`), 8 MB each, 64 MB in all.

## Anatomy and sizes

- The label in `body` 500, 6px above the box.
- Box: 1px `line-strong` border, dashed while empty and solid once there is an image, `radius-lg`, `surface`, padding 12px, gap 12px, wraps.
- A 72 × 72 px preview (1px `line`, `radius-lg`, `subtle` when empty); the name in `body` 500 (or "Drop an image here, or choose a file"); one caption line in `ink-faint` ("25 KB · Not saved yet" for a picked file); a 36px secondary button, "Choose file" or "Replace".
- Under the box: the rule in `caption` `ink-faint`, "WebP, PNG or JPG, up to 10 MB.", then the hint. Refusals in `body` `danger`.

## States

- Empty, picked (not saved yet), saved, read only.
- Refused before upload: "\"logo.heic\" is not WebP, PNG or JPG. Choose a WebP, PNG or JPG image." or "\"logo.png\" is 12.5 MB. Choose an image up to 10 MB."
- Refused by the server: its words, unchanged ("Brand logo must be square (1:1); received 300x200").

## Keyboard and screen readers

- The button opens the browser's file dialog; the browser handles Escape and returns focus.
- The button is described by the rule; refusals are announced as alerts.

## Do / Don't

- Do take `types` and `maxBytes` from the table.
- Do show the server's refusal word for word.
- Don't upload a file the rule refused.

## Source

- `apps/admin/src/redesign/ui/ImageUpload.tsx` and its test.
- `docs/design/admin-redesign/canvas/project/BrandsStates.dc.html` line 608 (the upload box) and `Brands.dc.html` lines 3327 to 3330 (the logo and cover fields).
